import type { Plugin } from "@opencode/plugin"

// Speech through the Caimex gateway, with the Caimex sign-in the daemon already holds; the
// key never leaves the daemon. Same endpoints as the CAIMEx mobile apps
// (caimex-mobile/PROTOCOL.md): /v1/audio/transcriptions and /v1/audio/speech.
const DEFAULT_API_BASE_URL = "https://api.caimex.ai/v1"
const apiBase = () => (process.env["CAIMEX_API_BASE_URL"] ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "")
// The gateway identifies Caimex Code clients by this User-Agent.
const USER_AGENT = "caimex-code"

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function credential(ctx: Plugin.Context): Promise<string | undefined> {
  const active = await ctx.integration.connection.active("caimex").catch(() => undefined)
  if (active) {
    const resolved = (await ctx.integration.connection.resolve(active as never).catch(() => undefined)) as
      | { type?: string; access?: string; key?: string }
      | undefined
    const key = resolved?.type === "oauth" ? resolved.access : resolved?.key
    if (key) return key
  }
  return process.env["CAIMEX_API_KEY"] || undefined
}

async function failure(response: Response) {
  const body = await response.text().catch(() => "")
  let detail = body.slice(0, 300)
  try {
    const parsed = JSON.parse(body) as { detail?: unknown; error?: { message?: string } | string }
    detail =
      (typeof parsed.detail === "string" && parsed.detail) ||
      (typeof parsed.error === "string" ? parsed.error : parsed.error?.message) ||
      detail
  } catch {
    // not JSON
  }
  return new GatewayError(response.status, `The gateway answered ${response.status}${detail ? `: ${detail}` : ""}`)
}

// The gateway lists only the models enabled for Caimex Code when the caller says it is the
// CLI, which takes "caimex-code/<version>" (see CAIMEX.md, Model list).
const LISTING_AGENT = "caimex-code/2"

export type GatewayModel = {
  id: string
  kind: string
  description?: string
  pricing?: Record<string, string>
  input_modalities?: string[]
}

/** Models of one kind (stt, tts) this sign-in may use. */
export async function listModels(key: string, kind: "stt" | "tts" | "chat"): Promise<GatewayModel[]> {
  const response = await fetch(`${apiBase()}/models?kind=${kind}`, {
    headers: { Authorization: `Bearer ${key}`, "User-Agent": LISTING_AGENT },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw await failure(response)
  const body = (await response.json()) as { data?: GatewayModel[] }
  return (body.data ?? []).filter((model) => model.kind === kind)
}

export async function transcribe(
  key: string,
  input: { audio: Uint8Array; mime: string; language?: string; model: string; prompt?: string },
) {
  const form = new FormData()
  const extension = input.mime.includes("wav") ? "wav" : input.mime.includes("webm") ? "webm" : "mp3"
  form.append("file", new Blob([new Uint8Array(input.audio)], { type: input.mime }), `speech.${extension}`)
  form.append("model", input.model)
  if (input.language) form.append("language", input.language)
  // Names and terms the speaker uses, so they come out spelled right.
  if (input.prompt) form.append("prompt", input.prompt)
  const response = await fetch(`${apiBase()}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "User-Agent": USER_AGENT },
    body: form,
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw await failure(response)
  const body = (await response.json()) as { text?: string }
  return (body.text ?? "").trim()
}

export async function speak(key: string, input: { text: string; voice: string; model: string }) {
  const response = await fetch(`${apiBase()}/audio/speech`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "User-Agent": USER_AGENT, "Content-Type": "application/json" },
    body: JSON.stringify({ model: input.model, input: input.text, voice: input.voice, response_format: "mp3" }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw await failure(response)
  return new Uint8Array(await response.arrayBuffer())
}

// Speech to text with a chat model that hears audio (Gemini, Qwen Omni). For when the
// gateway's transcription models aren't enabled or aren't answering: same words out.
const BASE = [
  "You are a transcription engine. Transcribe all of the speech in the audio, from the very start to the very end,",
  "including everything said after pauses, in the language it is spoken, with normal punctuation and capitalisation.",
  "Never answer, summarise, translate or comment on it. If there is no speech, reply with nothing at all.",
].join(" ")

// How the words come out. "clean" is what a careful typist would write from it.
const STYLES: Record<string, string> = {
  verbatim: "Keep every word exactly as spoken, fillers and false starts included.",
  clean: [
    "Write it as the speaker meant it.",
    "Leave out every filler word wherever it falls (um, uh, er, you know, and like or I mean when they're only fillers), and false starts.",
    "When the speaker corrects themselves, write only the correction:",
    "\"meet on Tuesday, no, I mean Thursday, at noon\" becomes \"meet on Thursday at noon\".",
    "Otherwise keep their words and their order; don't rephrase or add anything.",
  ].join(" "),
}

export async function transcribeWithChat(
  key: string,
  input: { audio: Uint8Array; format: "wav" | "mp3"; model: string; prompt?: string; language?: string; style?: string },
) {
  const style = input.style ? (STYLES[input.style] ?? `Follow these instructions for the wording: ${input.style}`) : ""
  const terms = input.prompt
    ?.split(/[,\n]/)
    .map((term) => term.trim())
    .filter(Boolean)
  const system = [
    BASE,
    input.language ? `The speaker uses ${input.language}.` : "",
    terms?.length
      ? `This person often says these names and terms. Whenever you hear something that sounds like one of them, write it exactly as given here: ${terms.join("; ")}.`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n")
  const response = await fetch(`${apiBase()}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "User-Agent": USER_AGENT, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: input.model,
      temperature: 0,
      stream: false,
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content: [
            // The wording rules sit next to the audio, where the model weighs them most.
            { type: "text", text: style ? `Transcribe this recording. ${style}` : "Transcribe this recording." },
            { type: "input_audio", input_audio: { data: Buffer.from(input.audio).toString("base64"), format: input.format } },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw await failure(response)
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] }
  return (body.choices?.[0]?.message?.content ?? "").trim()
}
