import { createMemo, createResource, createSignal, For, Match, Show, Switch } from "solid-js"
import type { Api, Session } from "../api"
import { folderName, relativeTime, tidyPath } from "../format"
import { Icon } from "../icons"
import type { Workspace } from "../workspace"
import { kindOf, previewURL, walk } from "./made"
import { local } from "../keys"
import { Failed, Placeholder } from "./list-state"

// Two quiet views of the same thing, shown in the Library: what the threads have made,
// and the folders they work in. A chat's own Made panel is only ever about one folder.
export function Artifacts(props: { ws: Workspace; api: Api; onOpen: (session: Session, path?: string) => void }) {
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
  const [found, { refetch: refetchFound }] = createResource(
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
        ["video", "Videos", "play"],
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
    <Show
      when={!found.error}
      fallback={<Failed what="Couldn't look through your threads' folders." onRetry={() => void refetchFound()} />}
    >
    <Show when={!found.loading || found.latest} fallback={<Placeholder tiles label="Looking for artifacts" />}>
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
                        <Switch fallback={<Icon name={group.icon} size={18} />}>
                          <Match when={item.kind === "image"}>
                            <img
                              src={`${previewURL(item.full)}?thumb=320`}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              onLoad={(event) => event.currentTarget.parentElement?.setAttribute("data-loaded", "")}
                            />
                          </Match>
                          <Match when={item.kind === "video"}>
                            <video src={`${previewURL(item.full)}#t=0.5`} preload="metadata" muted />
                            <span class="video-badge">
                              <Icon name="play" size={12} />
                            </span>
                          </Match>
                        </Switch>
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
    </Show>
  )
}

export function Projects(props: { ws: Workspace; onOpen: (session: Session, path?: string) => void }) {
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
        <div class="folder-head" aria-hidden="true">
          <span>Folder</span>
          <span class="spacer" />
          <span>Threads</span>
          <span class="folder-head-age">Last used</span>
        </div>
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
