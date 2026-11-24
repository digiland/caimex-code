import { createEffect, createResource, createSignal, For, Match, on, Show, Switch } from "solid-js"
import { isUser, type DiffFile, type FileEntry, type Session } from "../api"
import { highlight } from "../highlight"
import { Icon } from "../icons"
import type { Workspace } from "../workspace"
import { BrowserView } from "./browser"
import { Made } from "./made"
import { TerminalView } from "./terminal"
import { keys, local } from "../keys"

type Tab = "made" | "changes" | "files" | "side" | "terminal" | "browser"

// What the thread has touched on disk, and what's in its folder. Closed by default: it
// opens when the person wants to check the work, not before.
export function Panel(props: {
  ws: Workspace
  api: import("../api").Api
  session: Session
  // A file to show straight away in Made (from a "Preview" in the transcript).
  focus?: { path: string; at: number }
  onEditImage: (path: string) => void
  onClose: () => void
  // The thread's side chat, drawn by the app (it owns the Thread view).
  sideThread: (session: Session) => import("solid-js").JSX.Element
}) {
  const side = () => {
    const id = props.ws.sides[props.session.id]
    return id ? props.ws.sessions.list.find((item) => item.id === id) : undefined
  }
  const isCode = () => props.ws.kind(props.session) === "code"
  const [tab, setTab] = createSignal<Tab>(isCode() ? "changes" : "made")
  createEffect(
    on(
      () => props.focus?.at,
      (at) => at && setTab("made"),
      { defer: true },
    ),
  )
  // Show a side chat as soon as one is asked for, including when asking is what opened
  // this panel and the copy reaches the list a moment later.
  let shownSide = Date.now() - 5000
  createEffect(() => {
    const at = props.ws.sideAt()
    if (at > shownSide && side()) {
      shownSide = at
      setTab("side")
    }
  })
  const focusPath = () => {
    const path = props.focus?.path
    if (!path) return undefined
    const base = props.session.location.directory + "/"
    return path.startsWith(base) ? path.slice(base.length) : path
  }
  const directory = () => props.session.location.directory
  const [viewing, setViewing] = createSignal<string>()
  // Another thread is another folder: start from its top, on the tab that suits it.
  createEffect(
    on(
      () => props.session.id,
      () => {
        setViewing(undefined)
        setTab(isCode() ? "changes" : "made")
      },
      { defer: true },
    ),
  )
  const [version, setVersion] = createSignal(0)
  // The shell stays mounted once opened: switching to another tab must not close its
  // socket and replay the scrollback when coming back.
  const [openedTerminal, setOpenedTerminal] = createSignal(false)
  createEffect(() => {
    if (tab() === "terminal") setOpenedTerminal(true)
  })
  const [openedBrowser, setOpenedBrowser] = createSignal(false)
  createEffect(() => {
    if (tab() === "browser") setOpenedBrowser(true)
  })
  const [diff, { refetch }] = createResource(
    () => props.session.id,
    async (id) => {
      // Everything since the first question. A thread that moved folders can't be
      // compared across the move, so that falls back to the latest turn.
      const asked = (props.ws.conversations.state[id]?.messages ?? []).filter(isUser)
      const range = asked.length > 1 ? { from: asked[0].id, to: asked.at(-1)!.id } : undefined
      const whole = range && (await props.api.diff(id, range).catch(() => undefined))
      return whole ?? (await props.api.diff(id).catch(() => [] as DiffFile[]))
    },
  )
  // Changes land as the thread works; look again whenever a run ends.
  createEffect(
    on(
      () => props.ws.busy(props.session.id),
      (busy, was) => {
        if (!was || busy) return
        void refetch()
        // The folder has probably changed too.
        setVersion(version() + 1)
      },
    ),
  )
  const changes = () => (diff.error ? [] : (diff.latest ?? []))

  return (
    <aside class="panel" data-ui="panel">
      <header class="panel-head drag">
        <div class="filters nodrag" role="tablist">
          <button role="tab" aria-selected={tab() === "made"} onClick={() => setTab("made")}>
            Made
          </button>
          <button role="tab" aria-selected={tab() === "changes"} onClick={() => setTab("changes")}>
            Changes
            <Show when={changes().length}>
              <span class="count">{changes().length}</span>
            </Show>
          </button>
          <button role="tab" aria-selected={tab() === "files"} onClick={() => setTab("files")}>
            Files
          </button>
          <button role="tab" aria-selected={tab() === "terminal"} onClick={() => setTab("terminal")}>
            Terminal
          </button>
          <button role="tab" aria-selected={tab() === "browser"} onClick={() => setTab("browser")}>
            Browser
          </button>
          <Show when={side()}>
            <button role="tab" aria-selected={tab() === "side"} onClick={() => setTab("side")}>
              Side chat
            </button>
          </Show>
        </div>
        <span class="spacer" />
        <button
          class="ghost nodrag"
          title={local("Show folder in Finder")}
          onClick={() => void window.caimex.reveal(directory())}
        >
          <Icon name="folder" size={15} />
        </button>
        <button class="ghost nodrag" title={keys("Close (⌘J)")} onClick={props.onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      <div class="panel-body" classList={{ terminal: tab() === "terminal", browser: tab() === "browser" }}>
        <Switch>
          <Match when={tab() === "side" && side()}>
            {(copy) => (
              <div class="side-chat">
                <div class="side-chat-bar">
                  <span class="side-chat-note">A copy of this thread. The thread itself carries on undisturbed.</span>
                  <button
                    class="button quiet"
                    title="Put its last answer in the thread's message box"
                    onClick={() => props.ws.bringBack(props.session.id)}
                  >
                    Bring back
                  </button>
                  <button
                    class="ghost"
                    title="Close the side chat"
                    onClick={() => {
                      setTab(isCode() ? "changes" : "made")
                      void props.ws.closeSide(props.session.id)
                    }}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
                {props.sideThread(copy())}
              </div>
            )}
          </Match>
          <Match when={tab() === "made"}>
            <Made
              api={props.api}
              directory={directory()}
              version={version()}
              focus={focusPath()}
              onAsk={(text) => void props.ws.send(props.session.id, text, [])}
              onEditImage={props.onEditImage}
            />
          </Match>
          <Match when={tab() === "changes"}>
            <Show
              when={changes().length}
              fallback={
                <p class="empty">
                  {diff.loading
                    ? "Looking…"
                    : isCode()
                      ? "This thread hasn't changed any files."
                      : "Changes are tracked in folders under git. See Files for what's here."}
                </p>
              }
            >
              <For each={changes()}>{(file) => <Change file={file} />}</For>
            </Show>
          </Match>
          <Match when={tab() === "files"}>
            <Show
              when={!viewing()}
              fallback={
                <Preview
                  api={props.api}
                  directory={directory()}
                  path={viewing()!}
                  onBack={() => setViewing(undefined)}
                />
              }
            >
              <Tree api={props.api} directory={directory()} path="" depth={0} version={version()} onOpen={setViewing} />
            </Show>
          </Match>
        </Switch>
        <Show when={openedTerminal()}>
          <div class="terminal-slot" classList={{ hidden: tab() !== "terminal" }}>
            <TerminalView api={props.api} directory={directory()} visible={tab() === "terminal"} />
          </div>
        </Show>
        <Show when={openedBrowser()}>
          <div class="browser-wrap" classList={{ hidden: tab() !== "browser" }}>
            <BrowserView sessionID={props.session.id} directory={directory()} visible={tab() === "browser"} />
          </div>
        </Show>
      </div>
    </aside>
  )
}

function Change(props: { file: DiffFile }) {
  const [open, setOpen] = createSignal(false)
  // Hunk lines only: the patch's own file header says what the row already does.
  const lines = () =>
    props.file.patch.split("\n").filter((line) => !/^(diff --git|index |--- |\+\+\+ |Index: |={5,})/.test(line))
  return (
    <div class="change">
      <button class="change-row" onClick={() => setOpen(!open())}>
        <Icon name={open() ? "chevron" : "right"} size={12} />
        <span class="change-file" title={props.file.file}>
          <bdi>{props.file.file}</bdi>
        </span>
        <Show when={props.file.status !== "modified"}>
          <span class="change-status">{props.file.status === "added" ? "new" : "deleted"}</span>
        </Show>
        <span class="add">+{props.file.additions}</span>
        <span class="del">−{props.file.deletions}</span>
      </button>
      <Show when={open()}>
        <pre class="diff">
          <For each={lines()}>
            {(line) => (
              <span
                classList={{
                  add: line.startsWith("+"),
                  del: line.startsWith("-"),
                  hunk: line.startsWith("@@"),
                }}
              >
                {line + "\n"}
              </span>
            )}
          </For>
        </pre>
      </Show>
    </div>
  )
}

function Tree(props: {
  api: import("../api").Api
  directory: string
  path: string
  depth: number
  // Bumped when the folder should be read again.
  version: number
  onOpen: (path: string) => void
}) {
  const [entries] = createResource(
    () => [props.directory, props.path, props.version] as const,
    ([directory, path]) => props.api.listDir(directory, path).catch(() => [] as FileEntry[]),
  )
  const sorted = () =>
    [...(entries.error ? [] : (entries.latest ?? []))].sort(
      (a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.path.localeCompare(b.path),
    )
  return (
    <div class="tree">
      <For each={sorted()}>{(entry) => <Node {...props} entry={entry} />}</For>
      <Show when={!entries.loading && sorted().length === 0 && props.depth === 0}>
        <p class="empty">This folder is empty.</p>
      </Show>
    </div>
  )
}

function Node(props: {
  api: import("../api").Api
  directory: string
  depth: number
  version: number
  entry: FileEntry
  onOpen: (path: string) => void
}) {
  const [open, setOpen] = createSignal(false)
  const name = () => props.entry.path.replace(/\/$/, "").split("/").at(-1)
  const isFolder = () => props.entry.type === "directory"
  return (
    <>
      <button
        class="tree-row"
        style={{ "padding-left": `${10 + props.depth * 14}px` }}
        onClick={() => (isFolder() ? setOpen(!open()) : props.onOpen(props.entry.path))}
      >
        <Icon name={isFolder() ? (open() ? "chevron" : "right") : "file"} size={isFolder() ? 12 : 13} />
        <span class="truncate">{name()}</span>
      </button>
      <Show when={isFolder() && open()}>
        <Tree
          api={props.api}
          directory={props.directory}
          path={props.entry.path.replace(/\/$/, "")}
          depth={props.depth + 1}
          version={props.version}
          onOpen={props.onOpen}
        />
      </Show>
    </>
  )
}

function Preview(props: { api: import("../api").Api; directory: string; path: string; onBack: () => void }) {
  const [content] = createResource(
    () => props.path,
    async (path) => {
      const text = await props.api.readFile(props.directory, path)
      const clipped = text.length > 200_000 ? text.slice(0, 200_000) : text
      const html = await highlight(clipped, path.split(".").at(-1)).catch(() => undefined)
      return { text: clipped, html, cut: clipped.length < text.length }
    },
  )
  const value = () => (content.error ? undefined : content.latest)
  return (
    <div class="preview">
      <button class="tree-row back" onClick={props.onBack}>
        <Icon name="right" size={12} class="flip" />
        <span class="truncate">{props.path}</span>
      </button>
      <Switch>
        <Match when={content.error}>
          <p class="empty">This file can't be shown as text.</p>
        </Match>
        <Match when={value()?.html}>
          <div class="preview-code" innerHTML={value()!.html} />
        </Match>
        <Match when={value()}>
          <pre class="preview-code">{value()!.text}</pre>
        </Match>
      </Switch>
      <Show when={value()?.cut}>
        <p class="empty">Only the start of this file is shown.</p>
      </Show>
    </div>
  )
}
