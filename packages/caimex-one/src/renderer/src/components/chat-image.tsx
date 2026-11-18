import { createContext, createResource, createSignal, Match, onCleanup, Show, Switch, useContext } from "solid-js"
import type { Message, ToolPart } from "../api"
import { Icon } from "../icons"
import { local } from "../keys"
import { previewURL } from "../preview"
import { modelName } from "./images"

// A picture the assistant made in a chat. The service's image tool starts a job and
// returns at once; when the picture is saved it adds a notice to the thread (a
// "synthetic" message tagged with the job). Where the assistant asked, "Making a
// picture…" shows until the notice comes; the picture itself appears where it arrived,
// just before what the assistant says about it.

export const IMAGE_TOOL = "experimental_image_generate"
export const isImageJob = (part: { type: string; name?: string }) => part.type === "tool" && part.name === IMAGE_TOOL

export type ImageResult = { state: string; path?: string; model?: string; error?: string; prompt?: string }

type Notice = { type: string; text?: string; metadata?: { source?: string; jobID?: string; state?: string } }
export const isImageNotice = (message: { type: string }) =>
  message.type === "synthetic" && (message as Notice).metadata?.source === IMAGE_TOOL

// Every finished job in a thread, by job id: "Saved image: <file> (<provider/model>)."
// Each carries the prompt it was asked with, from the tool call that started it.
export function imageResults(messages: Message[]) {
  const results = new Map<string, ImageResult>()
  const prompts = new Map<string, string>()
  for (const message of messages) {
    if (message.type === "assistant")
      for (const part of (message as { content?: ToolPart[] }).content ?? []) {
        if (!isImageJob(part)) continue
        const id = jobOf(part)
        const prompt = part.state.input?.prompt
        if (id && typeof prompt === "string") prompts.set(id, prompt)
      }
    if (!isImageNotice(message)) continue
    const notice = message as Notice
    const id = notice.metadata?.jobID
    if (!id) continue
    const body = (notice.text ?? "").replace(/^<image[^>]*>\n?|\n?<\/image>$/g, "").trim()
    const saved = /Saved image: (.+) \(([^()]*)\)\./.exec(body)
    const state = notice.metadata?.state ?? (saved ? "completed" : "error")
    results.set(id, saved ? { state, path: saved[1], model: saved[2] } : { state, error: body || undefined })
  }
  for (const [id, result] of results) result.prompt = prompts.get(id)
  return results
}

// Pictures already shown by a card, so a reply that also links one doesn't show it twice.
export const sameImage = (a: string, b: string) => a.replace(/\.\w+$/, "") === b.replace(/\.\w+$/, "")

// The job a tool call started: its structured output, or the line it answered with.
export function jobOf(part: ToolPart) {
  const id = part.state.structured?.id
  if (typeof id === "string") return id
  const text = (part.state.content ?? []).map((item) => item.text ?? "").join("\n")
  return /Image job (\S+) started/.exec(text)?.[1]
}

export const ImageResultsContext = createContext<() => Map<string, ImageResult>>(() => new Map())
// Opens a picture in the image studio, to change it (app.tsx).
export const EditImageContext = createContext<((path: string) => void) | undefined>()
// A chat's folder: its pictures are copied in there (images/) so they're kept with it
// and show in Made and Artifacts. Unset for a code thread, whose folder is a project.
export const KeepImagesContext = createContext<string | undefined>()

// Where the assistant asked for a picture: a placeholder while it is being made, the
// reason if it couldn't start, and nothing once it is done (the picture shows further on).
export function ImageRequest(props: { part: ToolPart }) {
  const results = useContext(ImageResultsContext)
  const done = () => {
    const job = jobOf(props.part)
    return !!job && results().has(job)
  }
  const prompt = () => (typeof props.part.state.input?.prompt === "string" ? props.part.state.input.prompt : "")
  return (
    <Show when={!done()}>
      <figure class="chat-image" data-ui="chat-image-request">
        <Show
          when={props.part.state.status !== "error"}
          fallback={
            <div class="chat-image-failed">
              <Icon name="image" size={16} />
              Couldn't start the picture: {props.part.state.error?.message ?? "the image tool failed"}
            </div>
          }
        >
          <div class="chat-image-pending" role="status" title={prompt()}>
            <div class="chat-image-skeleton" />
            <span>
              <span class="pulse" /> Making a picture… <Elapsed since={props.part.time?.created} />
            </span>
          </div>
        </Show>
      </figure>
    </Show>
  )
}

// Seconds since the request, so a minute-long picture visibly hasn't stalled.
function Elapsed(props: { since?: number }) {
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))
  const seconds = () => (props.since ? Math.max(0, Math.round((now() - props.since) / 1000)) : 0)
  return (
    <Show when={seconds() >= 3}>
      <span class="chat-image-elapsed">
        {Math.floor(seconds() / 60)}:{String(seconds() % 60).padStart(2, "0")}
      </span>
    </Show>
  )
}

// A finished picture, where it arrived.
export function ChatImage(props: { jobID: string }) {
  const results = useContext(ImageResultsContext)
  const edit = useContext(EditImageContext)
  const keepIn = useContext(KeepImagesContext)
  const [note, setNote] = createSignal<string>()
  const result = () => results().get(props.jobID)
  const prompt = () => result()?.prompt ?? ""
  const made = () => (result()?.state === "completed" ? result()?.path : undefined)
  // Where the picture is shown from: in a chat, its own folder (copied in from the
  // service's temp folder if need be); otherwise where it was saved, which the preview
  // is told it may show (main/studio.ts). False when it can't be shown.
  // Never throws: one card that can't show its picture must not take the thread down.
  const [shown] = createResource(made, async (file): Promise<string | false> => {
    try {
      if (keepIn) return await window.caimex.studio.keepImage({ directory: keepIn, path: file })
      return (await window.caimex.studio.allowImage(file)) ? file : false
    } catch {
      try {
        return (await window.caimex.studio.allowImage(file)) ? file : false
      } catch {
        return false
      }
    }
  })
  const path = () => {
    const where = shown()
    return typeof where === "string" ? where : undefined
  }

  const act = async (run: () => Promise<unknown>, done?: string) => {
    try {
      await run()
      if (done) setNote(done)
    } catch (failure) {
      setNote(failure instanceof Error ? failure.message : String(failure))
    }
    setTimeout(() => setNote(undefined), 4000)
  }

  return (
    <figure class="chat-image" data-ui="chat-image">
      <Switch>
        <Match when={result() && result()!.state !== "completed"}>
          <div class="chat-image-failed">
            <Icon name="image" size={16} />
            {result()!.state === "cancelled" ? "The picture was cancelled." : (result()!.error ?? "The picture failed.")}
          </div>
        </Match>
        <Match when={path()}>
          <button class="chat-image-frame" title="Open it larger in the image studio" onClick={() => edit?.(path()!)}>
            <img src={previewURL(path()!)} alt={prompt()} />
          </button>
          <figcaption>
            <span class="chat-image-caption" title={prompt()}>
              {prompt()}
            </span>
            <span class="chat-image-actions">
              <Show when={edit}>
                <button class="ghost" title="Change it in the image studio" onClick={() => edit!(path()!)}>
                  <Icon name="brush" size={13} />
                  Edit
                </button>
              </Show>
              <button
                class="ghost"
                title="Copy the picture"
                onClick={() => void act(() => window.caimex.studio.copyImage(path()!), "Copied")}
              >
                <Icon name="copy" size={13} />
              </button>
              <button
                class="ghost"
                title="Save a copy somewhere else"
                onClick={() =>
                  void act(async () => {
                    const where = await window.caimex.studio.saveImageAs(path()!)
                    if (where) setNote("Saved")
                  })
                }
              >
                <Icon name="download" size={13} />
              </button>
              <button class="ghost" title={local("Show in Finder")} onClick={() => void window.caimex.reveal(path()!)}>
                <Icon name="folder" size={13} />
              </button>
            </span>
          </figcaption>
          <Show when={note() || result()?.model}>
            <span class="chat-image-meta">{note() ?? modelName(result()!.model!.split("/").at(-1)!)}</span>
          </Show>
        </Match>
        <Match when={made() && shown() === false}>
          <div class="chat-image-failed">
            <Icon name="image" size={16} />
            The picture was saved, but it can't be shown here: {made()}
          </div>
        </Match>
        <Match when={true}>
          <div class="chat-image-pending" role="status">
            <div class="chat-image-skeleton" />
          </div>
        </Match>
      </Switch>
    </figure>
  )
}
