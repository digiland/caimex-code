import { createMemo, createResource, createSignal, For, Match, Show, Switch } from "solid-js"
import type { Api, Session } from "../api"
import { folderName, relativeTime, tidyPath } from "../format"
import { Icon } from "../icons"
import type { Workspace } from "../workspace"
import { kindOf, previewURL, walk } from "./made"
import { local } from "../keys"

export type BrowseTab = "artifacts" | "projects"

const TABS: [BrowseTab, string][] = [
  ["artifacts", "Artifacts"],
  ["projects", "Projects"],
]

// Two quiet views of the same thing: what the threads have made, and the folders they
// work in. Both are reachable from the chat sidebar, where a chat's own Made panel is
// only ever about one folder.
export function Browse(props: {
  ws: Workspace
  api: Api
  start: BrowseTab
  onClose: () => void
  // A thread, and the piece to open in its Made panel when there is one.
  onOpen: (session: Session, path?: string) => void
}) {
  const [tab, setTab] = createSignal<BrowseTab>(props.start)
  return (
    <div class="overlay" onMouseDown={props.onClose}>
      <div
        class="dialog library"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.key === "Escape" && props.onClose()}
      >
        <header>
          <div class="filters" role="tablist">
            <For each={TABS}>
              {([id, label]) => (
                <button role="tab" aria-selected={tab() === id} onClick={() => setTab(id)}>
                  {label}
                </button>
              )}
            </For>
          </div>
          <button class="ghost" title="Close" onClick={props.onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <div class="library-body">
          <Switch>
            <Match when={tab() === "artifacts"}>
              <Artifacts ws={props.ws} api={props.api} onOpen={props.onOpen} />
            </Match>
            <Match when={tab() === "projects"}>
              <Projects ws={props.ws} onOpen={props.onOpen} />
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  )
}

function Artifacts(props: { ws: Workspace; api: Api; onOpen: (session: Session, path?: string) => void }) {
  // One scan per folder, newest threads first: a gallery shouldn't wait on every thread
  // ever opened, and several threads can share a folder anyway.
  const folders = createMemo(() => {
    const seen = new Map<string, Session>()
    const recent = [...props.ws.sessions.list]
      .filter((session) => !props.ws.isSide(session.id))
      .sort((a, b) => b.time.updated - a.time.updated)
    for (const session of recent) {
      if (!seen.has(session.location.directory)) seen.set(session.location.directory, session)
      if (seen.size >= 24) break
    }
    return [...seen.entries()]
  })
  const [found] = createResource(
    () =>
      folders()
        .map(([directory]) => directory)
        .join("|"),
    async () => {
      const scans = await Promise.all(
        folders().map(async ([directory, session]) => {
          await window.caimex.studio.allow(directory).catch(() => false)
          const paths = await walk(props.api, directory).catch(() => [] as string[])
          return paths.map((path) => ({
            session,
            path,
            full: `${directory}/${path}`,
            name: path.split("/").at(-1) ?? path,
            kind: kindOf(path) ?? "document",
          }))
        }),
      )
      return scans.flat()
    },
  )
  const groups = createMemo(() =>
    (
      [
        ["image", "Images", "image"],
        ["design", "Designs", "brush"],
        ["document", "Documents", "file"],
      ] as const
    )
      .map(([kind, label, icon]) => ({
        kind,
        label,
        icon,
        items: (found.error ? [] : (found.latest ?? []))
          .filter((item) => item.kind === kind)
          .sort((a, b) => b.session.time.updated - a.session.time.updated)
          .slice(0, 24),
      }))
      .filter((group) => group.items.length),
  )
  return (
    <Show when={!found.loading} fallback={<p class="empty">Looking…</p>}>
      <Show
        when={groups().length}
        fallback={
          <p class="empty">
            Nothing made yet. Designs, images and documents from any thread show up here once it has made one.
          </p>
        }
      >
        <For each={groups()}>
          {(group) => (
            <section class="made-group">
              <h3>
                {group.label} <span class="count">{group.items.length}</span>
              </h3>
              <div class="artifacts-grid">
                <For each={group.items}>
                  {(item) => (
                    <button
                      class="artifact-card"
                      title={item.full}
                      onClick={() => props.onOpen(item.session, item.full)}
                    >
                      <span class="artifact-preview">
                        <Show when={item.kind === "image"} fallback={<Icon name={group.icon} size={18} />}>
                          <img src={previewURL(item.full)} alt="" loading="lazy" />
                        </Show>
                      </span>
                      <span class="artifact-name truncate">{item.name}</span>
                      <span class="artifact-where truncate">{props.ws.threadTitle(item.session.id)}</span>
                    </button>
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

function Projects(props: { ws: Workspace; onOpen: (session: Session, path?: string) => void }) {
  const folders = createMemo(() => {
    const map = new Map<string, { directory: string; newest: Session; count: number; updated: number }>()
    for (const session of props.ws.sessions.list) {
      if (props.ws.isSide(session.id)) continue
      const entry = map.get(session.location.directory)
      if (!entry) {
        map.set(session.location.directory, {
          directory: session.location.directory,
          newest: session,
          count: 1,
          updated: session.time.updated,
        })
        continue
      }
      entry.count += 1
      if (session.time.updated > entry.updated) {
        entry.updated = session.time.updated
        entry.newest = session
      }
    }
    return [...map.values()].sort((a, b) => b.updated - a.updated)
  })
  return (
    <Show when={folders().length} fallback={<p class="empty">No folders yet. A thread makes one when it starts.</p>}>
      <div class="folder-list">
        <For each={folders()}>
          {(folder) => (
            <div class="folder-row">
              <button class="folder-open" onClick={() => props.onOpen(folder.newest)}>
                <Icon name="folder" size={15} />
                <span class="folder-name">{folderName(folder.directory)}</span>
                <span class="folder-path">{tidyPath(folder.directory, props.ws.places()?.home)}</span>
                <span class="count">{folder.count}</span>
                <span class="folder-age">{relativeTime(folder.updated)}</span>
              </button>
              <button class="ghost" title={local("Show in Finder")} onClick={() => void window.caimex.reveal(folder.directory)}>
                <Icon name="expand" size={13} />
              </button>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}
