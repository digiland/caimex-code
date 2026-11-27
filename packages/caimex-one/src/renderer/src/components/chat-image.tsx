import { createContext, createResource, createSignal, For, Match, onCleanup, Show, Switch, useContext } from "solid-js"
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

// Videos work the same way, from the video tool. The service named both "experimental_…"
// before 2.4; threads from then still carry the old names.
const IMAGE_TOOLS = new Set(["generate_image", "experimental_image_generate"])
const VIDEO_TOOLS = new Set(["generate_video", "experimental_video_generate"])
const isTool = (part: { type: string; name?: string }, names: Set<string>) =>
  part.type === "tool" && !!part.name && names.has(part.name)
export const isVideoJob = (part: { type: string; name?: string }) => isTool(part, VIDEO_TOOLS)
export const isImageJob = (part: { type: string; name?: string }) => isTool(part, IMAGE_TOOLS) || isVideoJob(part)

export type ImageResult = {
  state: string
  path?: string
  // A video job can save more than one.
  paths?: string[]
  video?: boolean
  model?: string
  error?: string
  prompt?: string
}

type Notice = {
  type: string
  text?: string
  metadata?: { source?: string; jobID?: string; state?: string; path?: string }
}
const noticeSource = (message: { type: string }) =>
  message.type === "synthetic" ? (message as Notice).metadata?.source : undefined
export const isImageNotice = (message: { type: string }) => {
  const source = noticeSource(message)
  return !!source && (IMAGE_TOOLS.has(source) || VIDEO_TOOLS.has(source))
}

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
    // The notice is wrapped in a tag (<image …>, <background-result kind="video" …>).
    const body = (notice.text ?? "").replace(/^<[^>]+>\n?|\n?<\/[^>]+>$/g, "").trim()
    if (VIDEO_TOOLS.has(notice.metadata?.source ?? "")) {
      // "Saved video: <file>." or "Saved 2 videos: <a>, <b>."
      const one = /Saved video: (.+)\.$/m.exec(body)?.[1]
      const many = /Saved \d+ videos: (.+)\.$/m.exec(body)?.[1]?.split(", ")
      const paths = many ?? (one ? [one] : [])
      const state = notice.metadata?.state ?? (paths.length ? "completed" : "error")
      results.set(
        id,
        paths.length
          ? { state, path: paths[0], paths, video: true }
          : { state, video: true, error: body || undefined },
      )
      continue
    }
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
  const what = () => (isVideoJob(props.part) ? "video" : "picture")
  return (
    <Show when={!done()}>
      <figure class="chat-image" data-ui="chat-image-request">
        <Show
          when={props.part.state.status !== "error"}
          fallback={
            <div class="chat-image-failed">
              <Icon name="image" size={16} />
              Couldn't start the {what()}: {props.part.state.error?.message ?? `the ${what()} tool failed`}
            </div>
          }
        >
          <div class="chat-image-pending" role="status" title={prompt()}>
            <div class="chat-image-skeleton" />
            <span>
              <span class="pulse" /> {what() === "video" ? "Making a video… this can take a few minutes" : "Making a picture…"}{" "}
              <Elapsed since={props.part.time?.created} />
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
  return (
    <Show when={results().get(props.jobID)?.video} fallback={<ChatPicture jobID={props.jobID} />}>
      <ChatVideo jobID={props.jobID} />
    </Show>
  )
}

// A finished video, where it arrived: played in place, with the same keep-and-show rules
// as a picture (a chat keeps its videos in videos/).
function ChatVideo(props: { jobID: string }) {
  const results = useContext(ImageResultsContext)
  const keepIn = useContext(KeepImagesContext)
  const [note, setNote] = createSignal<string>()
  const result = () => results().get(props.jobID)
  const made = () => (result()?.state === "completed" ? result()?.paths : undefined)
  const [shown] = createResource(made, async (files): Promise<string[] | false> => {
    const kept = await Promise.all(
      files.map(async (file) => {
        try {
          if (keepIn) return await window.caimex.studio.keepImage({ directory: keepIn, path: file })
        } catch {
          // fall through to showing it where it was saved
        }
        try {
          return (await window.caimex.studio.allowImage(file)) ? file : undefined
        } catch {
          return undefined
        }
      }),
    )
    const ok = kept.filter((file): file is string => !!file)
    return ok.length ? ok : false
  })
  const paths = () => {
    const where = shown()
    return Array.isArray(where) ? where : undefined
  }
  const save = async (path: string) => {
    try {
      if (await window.caimex.studio.saveImageAs(path)) setNote("Saved")
    } catch (failure) {
      setNote(failure instanceof Error ? failure.message : String(failure))
    }
    setTimeout(() => setNote(undefined), 4000)
  }
  return (
    <figure class="chat-image chat-video" data-ui="chat-video">
      <Switch>
        <Match when={result() && result()!.state !== "completed"}>
          <div class="chat-image-failed">
            <Icon name="image" size={16} />
            {result()!.state === "cancelled" ? "The video was cancelled." : (result()!.error ?? "The video failed.")}
          </div>
        </Match>
        <Match when={paths()}>
          <For each={paths()}>
            {(path) => (
              <>
                <video class="chat-video-frame" src={previewURL(path)} controls preload="metadata" playsinline />
                <figcaption>
                  <span class="chat-image-caption" title={result()?.prompt}>
                    {result()?.prompt ?? path.split("/").at(-1)}
                  </span>
                  <span class="chat-image-actions">
                    <button class="ghost" title="Save a copy somewhere else" onClick={() => void save(path)}>
                      <Icon name="download" size={13} />
                    </button>
                    <button class="ghost" title={local("Show in Finder")} onClick={() => void window.caimex.reveal(path)}>
                      <Icon name="folder" size={13} />
                    </button>
                  </span>
                </figcaption>
              </>
            )}
          </For>
          <Show when={note()}>
            <span class="chat-image-meta">{note()}</span>
          </Show>
        </Match>
        <Match when={made() && shown() === false}>
          <div class="chat-image-failed">
            <Icon name="image" size={16} />
            The video was saved, but it can't be played here: {made()!.join(", ")}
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

function ChatPicture(props: { jobID: string }) {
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
