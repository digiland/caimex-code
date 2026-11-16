import { createResource, createSignal, For, onCleanup, Show } from "solid-js"
import type { Api, DaemonEvent } from "../api"
import { Icon } from "../icons"

// Voice for a thread, two ways, in one bar above the composer:
//
// Talk: turn by turn through the Caimex gateway, with the service's caimex-voice plugin.
//   A turn ends when you pause; the gateway transcribes it, a voice agent answers and
//   can hand work to this thread (the same session you are looking at), and the reply is
//   read out. Talking over a reply cuts it off. The gateway key stays in the service.
// Live call: a realtime conversation with a model that speaks natively (OpenAI's
//   realtime models over WebRTC), brokered by the service with a connected account. It
//   knows what the thread is about; when you hang up, the transcript is saved beside the
//   thread's work.

const RPC = "caimexvoice"
type Mode = "talk" | "call"
type Phase = "off" | "starting" | "listening" | "transcribing" | "thinking" | "speaking" | "live"

const SAMPLE_RATE = 16_000
const SPEECH_LEVEL = 0.018
const BARGE_IN_LEVEL = 0.05
const END_OF_TURN_MS = 900
const MIN_SPEECH_MS = 350
const MAX_TURN_MS = 30_000

const LABELS: Record<Phase, string> = {
  off: "",
  starting: "Connecting…",
  listening: "Listening",
  transcribing: "Hearing you…",
  thinking: "Thinking…",
  speaking: "Speaking",
  live: "On a call",
}

// The plugin pushes things to say unprompted (work finished, a permission is needed) on
// the service's event stream; the workspace owns that stream and hands them over here.
const listeners = new Set<(event: DaemonEvent) => void>()
export function dispatchVoiceEvent(event: DaemonEvent) {
  if (event.type.startsWith(`rpc.${RPC}.`)) for (const listener of listeners) listener(event)
}

function wav(samples: Float32Array, rate: number) {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
  }
  text(0, "RIFF")
  view.setUint32(4, 36 + samples.length * 2, true)
  text(8, "WAVE")
  text(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, "data")
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Uint8Array(buffer)
}

function base64(bytes: Uint8Array) {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

function audioURL(data: string, mime: string) {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
  return URL.createObjectURL(new Blob([bytes], { type: mime }))
}

const describe = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause)).replace(/^The gateway answered \d+:\s*/, "")
const unrecoverable = (message: string) => /not enabled|sign in|no models|api key/i.test(message)
const micDenied =
  "Microphone access is off for Caimex One. Turn it on in System Settings → Privacy & Security → Microphone."

const level = (samples: Float32Array) => {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

type Line = { who: "you" | "it"; text: string }

export function VoiceBar(props: {
  api: Api
  sessionID: string
  directory: string
  title: string
  // What the thread is about, for a live call to start from.
  context: () => string
  voice?: string
  onClose: () => void
  onSaved: (path: string) => void
}) {
  const call = <T,>(method: string, input: unknown) => props.api.rpc<T>(RPC, method, input, props.directory)
  const [mode, setMode] = createSignal<Mode>("talk")
  const [phase, setPhase] = createSignal<Phase>("off")
  const [error, setError] = createSignal<string>()
  const [lines, setLines] = createSignal<Line[]>([])
  const [meter, setMeter] = createSignal(0)
  const say = (who: Line["who"], text: string) => setLines([...lines(), { who, text }].slice(-6))

  // Realtime models the service can start a call with right now (a connected account).
  const [live] = createResource(() =>
    props.api
      .voiceModels()
      .then((models) => models.filter((model) => model.available && model.transports.includes("webrtc")))
      .catch(() => []),
  )
  const liveModels = () => (live.error ? [] : (live.latest ?? []))

  // ---- talk: turn by turn -------------------------------------------------------
  let stream: MediaStream | undefined
  let context: AudioContext | undefined
  let processor: ScriptProcessorNode | undefined
  let player: HTMLAudioElement | undefined
  let unlisten: (() => void) | undefined
  let chunks: Float32Array[] = []
  let speechStart = 0
  let lastSpeech = 0
  let loudSince = 0
  const queued: string[] = []
  let busy = false

  const stopPlayback = () => {
    player?.pause()
    player = undefined
  }
  const fail = (cause: unknown) => {
    const message = describe(cause)
    setError(message)
    if (unrecoverable(message)) void stop()
    else if (phase() !== "off" && mode() === "talk") setPhase("listening")
  }

  const play = async (text: string) => {
    if (!text.trim() || phase() === "off") return
    setPhase("speaking")
    const result = await call<{ audio: string; mime: string }>("speak", { text, voice: props.voice })
    if (phase() !== "speaking") return
    const url = audioURL(result.audio, result.mime)
    await new Promise<void>((resolve) => {
      const audio = new Audio(url)
      player = audio
      audio.onended = audio.onpause = audio.onerror = () => resolve()
      void audio.play().catch(() => resolve())
    })
    URL.revokeObjectURL(url)
    player = undefined
    if (phase() === "speaking") setPhase("listening")
  }

  const drain = async () => {
    if (busy) return
    busy = true
    try {
      while (queued.length && phase() === "listening" && chunks.length === 0) {
        const text = queued.shift()!
        say("it", text)
        await play(text)
      }
    } catch (cause) {
      fail(cause)
    } finally {
      busy = false
    }
  }

  const finishTurn = async () => {
    const samples = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
    let offset = 0
    for (const chunk of chunks) {
      samples.set(chunk, offset)
      offset += chunk.length
    }
    chunks = []
    busy = true
    try {
      setPhase("transcribing")
      const { text } = await call<{ text: string }>("transcribe", {
        audio: base64(wav(samples, SAMPLE_RATE)),
        mime: "audio/wav",
      })
      if (phase() === "off") return
      if (!text.trim()) return setPhase("listening")
      say("you", text)
      setError(undefined)
      setPhase("thinking")
      const { reply } = await call<{ reply: string }>("turn", { sessionID: props.sessionID, text })
      if (phase() === "off") return
      say("it", reply)
      await play(reply)
    } catch (cause) {
      fail(cause)
    } finally {
      busy = false
      void drain()
    }
  }

  const onAudio = (event: AudioProcessingEvent) => {
    const samples = new Float32Array(event.inputBuffer.getChannelData(0))
    const now = performance.now()
    const loud = level(samples)
    setMeter(Math.min(1, loud * 12))
    if (phase() === "speaking") {
      if (loud > BARGE_IN_LEVEL) {
        loudSince ||= now
        if (now - loudSince > 250) {
          stopPlayback()
          setPhase("listening")
          speechStart = loudSince
          lastSpeech = now
          chunks = [samples]
        }
      } else loudSince = 0
      return
    }
    if (phase() !== "listening") return
    if (loud > SPEECH_LEVEL) {
      if (chunks.length === 0) speechStart = now
      lastSpeech = now
    }
    if (chunks.length === 0 && loud <= SPEECH_LEVEL) return
    chunks.push(samples)
    const long = now - speechStart > MAX_TURN_MS
    if ((now - lastSpeech > END_OF_TURN_MS || long) && lastSpeech - speechStart > MIN_SPEECH_MS) void finishTurn()
    else if (now - lastSpeech > END_OF_TURN_MS) chunks = []
  }

  async function startTalk() {
    const { signedIn } = await call<{ signedIn: boolean }>("start", { sessionID: props.sessionID })
    if (!signedIn) throw new Error("Sign in to Caimex first, in Settings.")
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    })
    context = new AudioContext({ sampleRate: SAMPLE_RATE })
    const source = context.createMediaStreamSource(stream)
    processor = context.createScriptProcessor(2048, 1, 1)
    processor.onaudioprocess = onAudio
    source.connect(processor)
    const sink = context.createGain()
    sink.gain.value = 0
    processor.connect(sink)
    sink.connect(context.destination)
    const listener = (event: DaemonEvent) => {
      if (!event.type.endsWith(".announce") || event.data.sessionID !== props.sessionID) return
      queued.push(String((event.data as { text?: unknown }).text ?? ""))
      void drain()
    }
    listeners.add(listener)
    unlisten = () => listeners.delete(listener)
    setPhase("listening")
  }

  // ---- live call: realtime over WebRTC ------------------------------------------
  let peer: RTCPeerConnection | undefined
  let speaker: HTMLAudioElement | undefined
  const transcript: Line[] = []

  async function startCall() {
    const model = liveModels()[0]
    if (!model) throw new Error("Connect an OpenAI account in Library → Connections for live calls.")
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    peer = new RTCPeerConnection()
    speaker = new Audio()
    speaker.autoplay = true
    peer.ontrack = (event) => {
      speaker!.srcObject = event.streams[0]
    }
    for (const track of stream.getTracks()) peer.addTrack(track, stream)
    const channel = peer.createDataChannel("oai-events")
    channel.onmessage = (message) => {
      const event = JSON.parse(String(message.data)) as { type?: string; transcript?: string }
      const text = event.transcript?.trim()
      if (!text) return
      if (event.type === "conversation.item.input_audio_transcription.completed") {
        say("you", text)
        transcript.push({ who: "you", text })
      }
      if (event.type === "response.output_audio_transcript.done" || event.type === "response.audio_transcript.done") {
        say("it", text)
        transcript.push({ who: "it", text })
      }
    }
    peer.onconnectionstatechange = () => {
      if (peer?.connectionState === "failed") fail(new Error("The call dropped."))
    }
    const offer = await peer.createOffer()
    await peer.setLocalDescription(offer)
    const answer = await props.api.voiceSession(model.model, offer.sdp ?? "", {
      instructions: `You are on a voice call with the person you work with in Caimex. Speak naturally and briefly. The conversation you are joining:\n\n${props.context()}`,
    })
    await peer.setRemoteDescription({ type: "answer", sdp: answer })
    setPhase("live")
  }

  async function saveTranscript() {
    if (!transcript.length) return
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")
    const body = [
      `# Call: ${props.title}`,
      "",
      `${new Date().toLocaleString()}`,
      "",
      ...transcript.map((line) => `**${line.who === "you" ? "You" : "Caimex"}:** ${line.text}\n`),
    ].join("\n")
    const path = await window.caimex.studio.saveText({
      directory: props.directory,
      name: `calls/${stamp}.md`,
      text: body,
    })
    props.onSaved(path)
  }

  // ---- both ----------------------------------------------------------------------
  async function start(next: Mode) {
    await stop()
    setMode(next)
    setError(undefined)
    setLines([])
    setPhase("starting")
    try {
      if (next === "talk") await startTalk()
      else await startCall()
    } catch (cause) {
      const denied = cause instanceof DOMException && cause.name === "NotAllowedError"
      await stop()
      setError(denied ? micDenied : describe(cause))
    }
  }

  async function stop() {
    const was = phase()
    setPhase("off")
    stopPlayback()
    processor?.disconnect()
    stream?.getTracks().forEach((track) => track.stop())
    await context?.close().catch(() => {})
    peer?.close()
    speaker?.pause()
    unlisten?.()
    processor = stream = context = peer = speaker = unlisten = undefined
    chunks = []
    queued.length = 0
    setMeter(0)
    if (mode() === "talk" && was !== "off") await call("stop", { sessionID: props.sessionID }).catch(() => {})
    if (mode() === "call" && was === "live") await saveTranscript().catch(() => {})
    transcript.length = 0
  }

  onCleanup(() => void stop())
  // Start listening as soon as the bar opens: that is what opening it means.
  queueMicrotask(() => void start("talk"))

  const on = () => phase() !== "off"
  return (
    <div class="voice" classList={{ on: on() }}>
      <div class="voice-head">
        <div class="filters" role="tablist">
          <button role="tab" aria-selected={mode() === "talk"} onClick={() => void start("talk")}>
            Talk
          </button>
          <button
            role="tab"
            aria-selected={mode() === "call"}
            disabled={!liveModels().length}
            title={
              liveModels().length
                ? `A live call with ${liveModels()[0].model}`
                : "Live calls need a connected OpenAI account (Library → Connections)"
            }
            onClick={() => void start("call")}
          >
            Live call
          </button>
        </div>
        <span class="voice-state">
          <span
            class="voice-orb"
            style={{ transform: `scale(${1 + meter() * 0.6})` }}
            classList={{ [phase()]: true }}
          />
          {error() ?? LABELS[phase()]}
        </span>
        <span class="spacer" />
        <Show
          when={on()}
          fallback={
            <button class="button" onClick={() => void start(mode())}>
              Start again
            </button>
          }
        >
          <button class="button danger" onClick={() => void stop()}>
            {mode() === "call" ? "Hang up" : "Stop"}
          </button>
        </Show>
        <button
          class="ghost"
          title="Close voice"
          onClick={() => {
            void stop()
            props.onClose()
          }}
        >
          <Icon name="close" size={13} />
        </button>
      </div>
      <Show when={lines().length}>
        <div class="voice-lines">
          <For each={lines()}>
            {(line) => (
              <p classList={{ you: line.who === "you" }}>
                <span>{line.who === "you" ? "You" : "Caimex"}</span>
                {line.text}
              </p>
            )}
          </For>
        </div>
      </Show>
      <Show when={!lines().length && phase() === "listening" && mode() === "talk"}>
        <p class="voice-hint">
          Speak naturally and pause when you're done. Ask it to do things: it can hand work to this thread and tell you
          when it's finished.
        </p>
      </Show>
    </div>
  )
}
