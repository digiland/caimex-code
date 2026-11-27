import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js"
import { Portal } from "solid-js/web"
import type { Api, FileEntry } from "../api"
import { Icon } from "../icons"
import { Markdown } from "./markdown"
import { previewURL } from "../preview"
import { local } from "../keys"

// What a thread has made: designs, images, documents. A chat's folder is its workbench,
// and this is the view onto it — rendered, not listed — with the few things you do with
// a finished piece: look at it properly, export it, ask for a change.


export { previewURL }

const DESIGN = /\.(html?|svg)$/i
const IMAGE = /\.(png|jpe?g|webp|gif)$/i
const VIDEO = /\.(mp4|m4v|mov|webm)$/i
const DOCUMENT = /\.(md|pdf|txt|csv)$/i
export const kindOf = (path: string) =>
  DESIGN.test(path)
    ? "design"
    : IMAGE.test(path)
      ? "image"
      : VIDEO.test(path)
        ? "video"
        : DOCUMENT.test(path)
          ? "document"
          : undefined

// Folders that are never the work itself.
const SKIP = /^(\.|node_modules$|__pycache__$|dist$|build$|venv$|\.venv$)/

export async function walk(api: Api, directory: string) {
  const top = await api.listDir(directory).catch(() => [] as FileEntry[])
  const nested = await Promise.all(
    top
      .filter((entry) => entry.type === "directory" && !SKIP.test(entry.path.split("/").at(-1) ?? ""))
      .slice(0, 12)
      .map((entry) => api.listDir(directory, entry.path.replace(/\/$/, "")).catch(() => [] as FileEntry[])),
  )
  return [...top, ...nested.flat()]
    .filter((entry) => entry.type === "file" && kindOf(entry.path))
    .map((entry) => entry.path)
    .slice(0, 300)
}

// The size a design is meant to be shown at: `<meta name="caimex:size" content="1080x1350">`
// (see the design-studio skill), else a desktop page; its pages are `[data-page]` sections.
function sizeOf(html: string) {
  const match = /<meta[^>]+name=["']caimex:size["'][^>]+content=["'](\d+)\s*x\s*(\d+)["']/i.exec(html)
  const width = match ? Number(match[1]) : 1280
  const height = match ? Number(match[2]) : 800
  const pages = (html.match(/data-page\b/g) ?? []).length
  return { width, height, pages: Math.max(1, pages), sized: !!match }
}

const TWEAKS = ["Bolder", "More minimal", "Dark version", "Tighter copy", "Fix spacing", "Add a photo"]

export function Made(props: {
  api: Api
  directory: string
  // Bumped when the folder may have changed.
  version: number
  focus?: string
  onAsk: (text: string) => void
  onEditImage: (path: string) => void
}) {
  const [files, { refetch }] = createResource(
    () => [props.directory, props.version] as const,
    async ([directory]) => {
      await window.caimex.studio.allow(directory)
      return walk(props.api, directory)
    },
  )
  const list = () => (files.error ? [] : (files.latest ?? []))
  const [viewing, setViewing] = createSignal<string | undefined>(props.focus)
  createEffect(
    on(
      () => props.focus,
      (focus) => focus && setViewing(focus),
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => props.directory,
      () => setViewing(undefined),
      { defer: true },
    ),
  )
  const groups = createMemo(() =>
    (
      [
        ["design", "Designs"],
        ["image", "Images"],
        ["video", "Videos"],
        ["document", "Documents"],
      ] as const
    )
      .map(([kind, label]) => ({
        kind,
        label,
        items: list()
          .filter((path) => kindOf(path) === kind)
          .sort((a, b) => b.localeCompare(a)),
      }))
      .filter((group) => group.items.length),
  )

  return (
    <Show
      when={!viewing()}
      fallback={
        <Viewer
          api={props.api}
          directory={props.directory}
          path={viewing()!}
          onBack={() => {
            setViewing(undefined)
            void refetch()
          }}
          onAsk={props.onAsk}
          onEditImage={props.onEditImage}
        />
      }
    >
      <Show
        when={groups().length}
        fallback={
          <p class="empty">
            {files.loading
              ? "Looking…"
              : "Nothing made here yet. Ask for a design, an image or a report and it shows up here, ready to look at and export."}
          </p>
        }
      >
        <For each={groups()}>
          {(group) => (
            <section class="made-group">
              <h3>
                {group.label} <span class="count">{group.items.length}</span>
              </h3>
              <div class={group.kind === "image" || group.kind === "video" ? "made-grid" : "made-list"}>
                <For each={group.items}>
                  {(path) => (
                    <Switch>
                      <Match when={group.kind === "image"}>
                        <button class="made-thumb" title={path} onClick={() => setViewing(path)}>
                          <img src={`${previewURL(`${props.directory}/${path}`)}?thumb=320`} alt={path} loading="lazy" decoding="async" />
                        </button>
                      </Match>
                      <Match when={group.kind === "video"}>
                        <button class="made-thumb video-thumb" title={path} onClick={() => setViewing(path)}>
                          {/* The first frame stands in for a thumbnail; #t nudges past a black opening frame. */}
                          <video src={`${previewURL(`${props.directory}/${path}`)}#t=0.5`} preload="metadata" muted />
                          <span class="video-badge">
                            <Icon name="play" size={12} />
                          </span>
                        </button>
                      </Match>
                      <Match when={group.kind === "design"}>
                        <button class="made-card" onClick={() => setViewing(path)}>
                          <DesignThumb src={previewURL(`${props.directory}/${path}`)} title={path} />
                          <span class="made-name">{path.split("/").at(-1)}</span>
                        </button>
                      </Match>
                      <Match when={true}>
                        <button class="tree-row" onClick={() => setViewing(path)}>
                          <Icon name="file" size={13} />
                          <span class="truncate">{path}</span>
                        </button>
                      </Match>
                    </Switch>
                  )}
                </For>
              </div>
            </section>
          )}
        </For>
      </Show>
    </Show>
  )
}

function Viewer(props: {
  api: Api
  directory: string
  path: string
  onBack: () => void
  onAsk: (text: string) => void
  onEditImage: (path: string) => void
}) {
  const full = () => `${props.directory}/${props.path}`
  const kind = () => kindOf(props.path)
  const [expanded, setExpanded] = createSignal(false)
  const [exporting, setExporting] = createSignal<string>()
  const [exported, setExported] = createSignal<string>()
  const [text] = createResource(
    () => (kind() === "design" || /\.(md|txt|csv)$/i.test(props.path) ? props.path : undefined),
    (path) => props.api.readFile(props.directory, path).catch(() => ""),
  )
  const size = () => sizeOf(text.error ? "" : (text.latest ?? ""))

  async function exportAs(format: "png" | "pdf") {
    setExporting(format)
    setExported(undefined)
    try {
      const { width, height, pages } = size()
      const path = await window.caimex.studio.export({
        path: full(),
        format,
        width,
        height: format === "pdf" ? height : height * pages,
      })
      setExported(path)
      void window.caimex.reveal(path)
    } catch (error) {
      setExported(error instanceof Error ? error.message : String(error))
    } finally {
      setExporting(undefined)
    }
  }

  return (
    <div class="viewer">
      <div class="viewer-bar">
        <button class="ghost" title="Back to everything made here" onClick={props.onBack}>
          <Icon name="right" size={12} class="flip" />
        </button>
        <span class="viewer-name" title={props.path}>
          {props.path}
        </span>
        <Show when={kind() !== "document" || props.path.endsWith(".md")}>
          <button class="ghost" title="Look at it properly" onClick={() => setExpanded(true)}>
            Expand
          </button>
        </Show>
        <button class="ghost" title={local("Show in Finder")} onClick={() => void window.caimex.reveal(full())}>
          <Icon name="folder" size={14} />
        </button>
      </div>
      <Stage path={full()} kind={kind()} text={text.error ? "" : (text.latest ?? "")} size={size()} />
      <Switch>
        <Match when={kind() === "design"}>
          <div class="viewer-actions">
            <button class="button" disabled={!!exporting()} onClick={() => void exportAs("png")}>
              {exporting() === "png" ? "Exporting…" : "Export PNG"}
            </button>
            <button class="button" disabled={!!exporting()} onClick={() => void exportAs("pdf")}>
              {exporting() === "pdf" ? "Exporting…" : "Export PDF"}
            </button>
          </div>
          <Show when={exported()}>
            <p class="lib-hint">Saved {exported()!.split("/").at(-1)} beside the design.</p>
          </Show>
          <div class="tweaks">
            <For each={TWEAKS}>
              {(tweak) => (
                <button
                  class="chip"
                  onClick={() =>
                    props.onAsk(
                      `Revise ${props.path}: ${tweak.toLowerCase()}. Keep the same format, size and content otherwise, and edit the file in place.`,
                    )
                  }
                >
                  {tweak}
                </button>
              )}
            </For>
          </div>
        </Match>
        <Match when={kind() === "image"}>
          <div class="viewer-actions">
            <button class="button" onClick={() => props.onEditImage(full())}>
              <Icon name="brush" size={13} />
              Edit in Image studio
            </button>
          </div>
        </Match>
      </Switch>
      <Show when={expanded()}>
        <Portal>
          <div class="overlay stage-overlay" onMouseDown={() => setExpanded(false)}>
            <div class="stage-large" onMouseDown={(event) => event.stopPropagation()}>
              <div class="viewer-bar">
                <span class="viewer-name">{props.path}</span>
                <button class="ghost" title="Close" onClick={() => setExpanded(false)}>
                  <Icon name="close" size={14} />
                </button>
              </div>
              <Stage path={full()} kind={kind()} text={text.error ? "" : (text.latest ?? "")} size={size()} large />
            </div>
          </div>
        </Portal>
      </Show>
    </div>
  )
}

// The piece itself, fitted to the space it has. A design is laid out at its own size
// and scaled down, so a 1080px poster looks like the poster rather than reflowing.
function Stage(props: {
  path: string
  kind: string | undefined
  text: string
  size: { width: number; height: number; pages: number; sized: boolean }
  large?: boolean
}) {
  let box!: HTMLDivElement
  const [width, setWidth] = createSignal(0)
  createEffect(() => {
    const observer = new ResizeObserver(() => setWidth(box.clientWidth))
    observer.observe(box)
    setWidth(box.clientWidth)
    onCleanup(() => observer.disconnect())
  })
  const scale = () => (width() ? Math.min(1, width() / props.size.width) : 0.3)
  const tall = () => props.size.height * props.size.pages
  return (
    <div class="stage-box" classList={{ large: props.large }} ref={box}>
      <Switch>
        <Match when={props.kind === "design"}>
          <div class="stage-fit" style={{ height: `${tall() * scale()}px` }}>
            <iframe
              src={previewURL(props.path)}
              sandbox="allow-scripts"
              title={props.path}
              style={{
                width: `${props.size.width}px`,
                height: `${tall()}px`,
                transform: `scale(${scale()})`,
              }}
            />
          </div>
        </Match>
        <Match when={props.kind === "image"}>
          <img class="stage-image" src={previewURL(props.path)} alt="" />
        </Match>
        <Match when={props.kind === "video"}>
          <video class="stage-video" src={previewURL(props.path)} controls preload="metadata" playsinline />
        </Match>
        <Match when={props.path.endsWith(".pdf")}>
          <iframe class="stage-pdf" src={previewURL(props.path)} title={props.path} />
        </Match>
        <Match when={props.path.endsWith(".md")}>
          <div class="stage-doc">
            <Markdown text={props.text} />
          </div>
        </Match>
        <Match when={true}>
          <pre class="preview-code">{props.text}</pre>
        </Match>
      </Switch>
    </div>
  )
}

// A design's first screen, drawn at desktop width and scaled to the card. The scale is
// measured, not fixed, so the page fills the card at any panel width; a shimmer stands
// in until the page has loaded.
const DESIGN_WIDTH = 1280
function DesignThumb(props: { src: string; title: string }) {
  const [scale, setScale] = createSignal(0)
  const [loaded, setLoaded] = createSignal(false)
  let observer: ResizeObserver | undefined
  onCleanup(() => observer?.disconnect())
  return (
    <span
      class="made-frame"
      classList={{ loading: !loaded() }}
      ref={(element) => {
        observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / DESIGN_WIDTH))
        observer.observe(element)
      }}
    >
      <Show when={scale() > 0}>
        <iframe
          src={props.src}
          sandbox="allow-scripts"
          tabindex="-1"
          loading="lazy"
          title={props.title}
          style={{ transform: `scale(${scale()})` }}
          onLoad={() => setLoaded(true)}
        />
      </Show>
    </span>
  )
}
