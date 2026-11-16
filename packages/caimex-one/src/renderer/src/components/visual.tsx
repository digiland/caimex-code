import { createEffect, createResource, createSignal, on, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import type { ToolPart } from "../api"
import { Icon } from "../icons"
import { currentAppearance, themeTick, visualVars } from "../themes"

// A page an agent made to show rather than tell (the work plugin's show_visual tool):
// a chart, a table, a diagram, right where the answer is. It runs in a sandboxed frame
// on its own preview:// address with no network (see stageVisual in main/studio.ts),
// starts in the app's colours and follows them when they change.

const MIN = 80
const MAX = 1600

export const isVisual = (part: { type: string; name?: string }) => part.type === "tool" && part.name === "show_visual"

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "visual"

export function Visual(props: { part: ToolPart; base?: string; onPreview?: (path: string) => void }) {
  const input = () => (props.part.state.input ?? {}) as { title?: string; html?: string; height?: number }
  const output = () =>
    (props.part.state.content ?? [])
      .map((item) => item.text ?? "")
      .join("")
      .trim()
  const status = () => props.part.state.status
  // The plugin refused it (a script that doesn't parse, a blocked host): the agent was
  // told and usually tries again, so a quiet line is enough.
  const refused = () => status() === "error" || output().startsWith("Failed")
  const ready = () => status() === "completed" && !refused() && !!input().html

  return (
    <Show
      when={ready()}
      fallback={
        <Show when={status() === "running" || status() === "pending"} fallback={<VisualRefused title={input().title} />}>
          <div class="visual-pending" data-ui="visual">
            <span class="pulse" />
            Drawing {input().title ? `“${input().title}”` : "a visual"}
          </div>
        </Show>
      }
    >
      <VisualFrame
        title={input().title || "Visual"}
        html={input().html!}
        height={input().height}
        base={props.base}
        onPreview={props.onPreview}
      />
    </Show>
  )
}

function VisualRefused(props: { title?: string }) {
  return (
    <div class="note left">
      {props.title ? `“${props.title}”` : "A visual"} didn't pass its check, so it isn't shown
    </div>
  )
}

function VisualFrame(props: {
  title: string
  html: string
  height?: number
  base?: string
  onPreview?: (path: string) => void
}) {
  let frame: HTMLIFrameElement | undefined
  const start = () => Math.min(Math.max(props.height ?? 320, MIN), MAX)
  const [height, setHeight] = createSignal(start())
  const [full, setFull] = createSignal(false)
  const [saved, setSaved] = createSignal<string>()
  // Staged once with the colours of the moment; later changes go in by message.
  const [url] = createResource(
    () => props.html,
    (html) => window.caimex.visual.stage({ html, vars: visualVars(), appearance: currentAppearance() }),
  )

  const listener = (event: MessageEvent) => {
    if (!frame || event.source !== frame.contentWindow) return
    const data = event.data as { caimexVisual?: boolean; type?: string; height?: number; href?: string }
    if (!data?.caimexVisual) return
    if (data.type === "size" && typeof data.height === "number")
      setHeight(Math.min(Math.max(Math.ceil(data.height), MIN), MAX))
    if (data.type === "link" && typeof data.href === "string" && /^https?:\/\//.test(data.href))
      void window.caimex.openExternal(data.href)
  }
  window.addEventListener("message", listener)
  onCleanup(() => window.removeEventListener("message", listener))

  const recolour = () =>
    frame?.contentWindow?.postMessage(
      { caimexTheme: true, vars: visualVars(), appearance: currentAppearance() },
      "*",
    )
  createEffect(on(themeTick, () => requestAnimationFrame(recolour), { defer: true }))

  async function save() {
    if (!props.base) return
    const name = `designs/${slug(props.title)}.html`
    const page = /<html/i.test(props.html)
      ? props.html
      : `<!doctype html><html><head><meta charset="utf-8"><title>${props.title.replace(/</g, "&lt;")}</title><style>:root{${visualVars()}}body{margin:24px;font:14px/1.5 var(--font-sans);color:var(--foreground);background:var(--background)}</style></head><body>${props.html}</body></html>`
    const path = await window.caimex.studio.saveText({ directory: props.base, name, text: page })
    setSaved(path)
    props.onPreview?.(path)
  }

  const body = (big: boolean) => (
    <Show when={url()}>
      <iframe
        ref={(element) => (frame = element)}
        class="visual-frame"
        src={url()}
        title={props.title}
        sandbox="allow-scripts"
        style={{ height: big ? "100%" : `${height()}px` }}
        onLoad={recolour}
      />
    </Show>
  )

  return (
    <figure class="visual" data-ui="visual">
      <figcaption class="visual-head">
        <span class="visual-title">{props.title}</span>
        <span class="spacer" />
        <Show when={props.base}>
          <button class="ghost" title="Save to designs/ and open it in Made" onClick={() => void save()}>
            <Icon name={saved() ? "check" : "download"} size={13} />
          </button>
        </Show>
        <button class="ghost" title="Copy its HTML" onClick={() => void navigator.clipboard.writeText(props.html)}>
          <Icon name="copy" size={13} />
        </button>
        <button class="ghost" title="Look at it full size" onClick={() => setFull(true)}>
          <Icon name="expand" size={13} />
        </button>
      </figcaption>
      <Show when={!full()}>{body(false)}</Show>
      <Show when={full()}>
        <Portal>
          <div
            class="overlay visual-overlay"
            onMouseDown={() => setFull(false)}
            onKeyDown={(event) => event.key === "Escape" && setFull(false)}
          >
            <div class="visual-full" onMouseDown={(event) => event.stopPropagation()}>
              <div class="visual-head">
                <span class="visual-title">{props.title}</span>
                <span class="spacer" />
                <button class="ghost" title="Close" autofocus onClick={() => setFull(false)}>
                  <Icon name="close" size={14} />
                </button>
              </div>
              <div class="visual-full-body">{body(true)}</div>
            </div>
          </div>
        </Portal>
      </Show>
    </figure>
  )
}
