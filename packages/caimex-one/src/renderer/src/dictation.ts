// Listening for dictation, for both the overlay (anywhere on the Mac) and the composer's
// mic. Speech is cut at natural pauses and each piece goes off to be transcribed while
// the person keeps talking, so the words appear as they speak and only the last piece is
// left to wait for when they stop. Pieces come back in any order; they're shown in the
// order they were said.

const RATE = 16_000
const FRAME = 2048
// Loud enough to be speech rather than room noise (RMS of -1..1 samples).
const SPEECH = 0.012
// A pause this long ends a piece, once the piece is long enough to be worth sending.
const PAUSE_MS = 550
const MIN_PIECE_MS = 1_600
const MAX_PIECE_MS = 20_000
// Quiet kept before speech starts, so the first syllable isn't clipped.
const PRE_ROLL_MS = 300

function wav(samples: Float32Array) {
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
  view.setUint32(24, RATE, true)
  view.setUint32(28, RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, "data")
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  let binary = ""
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

const rms = (samples: Float32Array) => {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

export const micDenied =
  "Microphone access is off for Caimex One. Turn it on in System Settings → Privacy & Security → Microphone."

type Piece = { text?: string; model?: string; failed?: string; done: boolean }

export type Listening = {
  // The words so far, and whether more are on the way.
  onText: (text: string, pending: number) => void
  onLevel: (level: number) => void
  // Code editors and terminals: exact words.
  exact?: boolean
}

export class Dictation {
  private stream?: MediaStream
  private context?: AudioContext
  private processor?: ScriptProcessorNode
  private current: Float32Array[] = []
  private preRoll: Float32Array[] = []
  private speaking = false
  private heard = false
  private pieceStart = 0
  private lastSpeech = 0
  // How many frames of the current piece end with speech: the quiet after it isn't sent.
  private spokenFrames = 0
  private pieces: Piece[] = []
  private waits: Promise<void>[] = []
  private stopped = false
  readonly started = Date.now()

  constructor(private readonly listening: Listening) {}

  async start() {
    // Dev builds: the live recorder, for looking at from DevTools.
    if (import.meta.env.DEV) (window as unknown as { __dictation?: Dictation }).__dictation = this
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    })
    this.context = new AudioContext({ sampleRate: RATE })
    const source = this.context.createMediaStreamSource(this.stream)
    this.processor = this.context.createScriptProcessor(FRAME, 1, 1)
    this.processor.onaudioprocess = (event) => this.hear(new Float32Array(event.inputBuffer.getChannelData(0)))
    source.connect(this.processor)
    const sink = this.context.createGain()
    sink.gain.value = 0
    this.processor.connect(sink)
    sink.connect(this.context.destination)
  }

  private hear(samples: Float32Array) {
    if (this.stopped) return
    const now = performance.now()
    const level = rms(samples)
    this.listening.onLevel(Math.min(1, level * 14))
    const loud = level > SPEECH
    if (!this.speaking && !this.current.length) {
      // Waiting for speech: keep a little of the quiet before it.
      this.preRoll.push(samples)
      while (this.preRoll.length * (FRAME / RATE) * 1000 > PRE_ROLL_MS) this.preRoll.shift()
      if (!loud) return
      this.current = [...this.preRoll]
      this.preRoll = []
      this.pieceStart = now
    }
    this.current.push(samples)
    if (loud) {
      this.spokenFrames = this.current.length
      this.speaking = true
      this.heard = true
      this.lastSpeech = now
    }
    const long = now - this.pieceStart
    const paused = now - this.lastSpeech > PAUSE_MS
    if ((paused && long > MIN_PIECE_MS) || long > MAX_PIECE_MS) this.cut()
    else if (paused && !this.heard) this.current = []
  }

  // Sends what has been said since the last cut.
  private cut() {
    // Up to a moment after the last word: trailing quiet only costs time to transcribe.
    const tail = Math.ceil((300 / 1000) * (RATE / FRAME))
    const frames = this.current.slice(0, this.spokenFrames + tail)
    const spoke = this.heard
    this.current = []
    this.spokenFrames = 0
    this.speaking = false
    this.heard = false
    if (!spoke || !frames.length) return
    const samples = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0))
    let offset = 0
    for (const frame of frames) {
      samples.set(frame, offset)
      offset += frame.length
    }
    const piece: Piece = { done: false }
    this.pieces.push(piece)
    this.show()
    const audio = wav(samples)
    const attempt = () => window.caimex.dictation.transcribe(audio, this.listening.exact)
    this.waits.push(
      attempt()
        .catch(() => attempt())
        .then(
          (result) => {
            piece.text = result.text.trim()
            piece.model = result.model
          },
          (error) => {
            piece.failed = error instanceof Error ? error.message : String(error)
          },
        )
        .finally(() => {
          piece.done = true
          this.show()
        }),
    )
  }

  private show() {
    this.listening.onText(this.text(), this.pieces.filter((piece) => !piece.done).length)
  }

  // The pieces as one text. Each was transcribed alone, so a piece after a finished
  // sentence gets its capital back.
  text() {
    return this.pieces
      .filter((piece) => piece.text)
      .reduce((out, piece) => {
        const next = piece.text!.trim()
        if (!out) return next
        const starts = /[.!?…]["”')\]]?$/.test(out) ? next.charAt(0).toLocaleUpperCase() + next.slice(1) : next
        return `${out} ${starts}`
      }, "")
      .replace(/\s+/g, " ")
      .trim()
  }

  /** Stops listening and waits for every piece; resolves with the words. */
  async finish() {
    this.cut()
    this.stopped = true
    this.release()
    await Promise.all(this.waits)
    const failed = this.pieces.find((piece) => piece.failed)
    const text = this.text()
    if (!text && failed) throw new Error(failed.failed)
    return { text, model: this.pieces.find((piece) => piece.model)?.model, seconds: (Date.now() - this.started) / 1000 }
  }

  cancel() {
    this.stopped = true
    this.release()
  }

  private release() {
    this.processor?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    void this.context?.close().catch(() => {})
    this.processor = undefined
    this.stream = undefined
    this.context = undefined
    this.listening.onLevel(0)
  }
}

// A soft tick for start and stop, so the person knows without looking.
export function chime(up: boolean) {
  try {
    const context = new AudioContext()
    const tone = context.createOscillator()
    const gain = context.createGain()
    tone.type = "sine"
    tone.frequency.setValueAtTime(up ? 660 : 520, context.currentTime)
    tone.frequency.exponentialRampToValueAtTime(up ? 880 : 390, context.currentTime + 0.09)
    gain.gain.setValueAtTime(0.0001, context.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.08, context.currentTime + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.14)
    tone.connect(gain).connect(context.destination)
    tone.start()
    tone.stop(context.currentTime + 0.16)
    tone.onended = () => void context.close()
  } catch {
    // no sound is fine
  }
}
