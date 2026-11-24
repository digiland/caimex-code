import { createMemo, createResource, createSignal, For, onMount, Show } from "solid-js"
import { isOwnAgent } from "../avatars"
import { matches, relativeTime } from "../format"
import { Icon, type IconName } from "../icons"
import { pickableRoles, roleLabel } from "../threads"
import { chooseAppearance } from "../themes"
import { NEW, type Workspace } from "../workspace"
import { local } from "../keys"

type Entry = {
  id: string
  label: string
  find?: string
  detail?: string
  icon: IconName
  group: string
  run: () => void
}

// Everything reachable from the keyboard: jump to a thread, or change who is working
// and with which model, without hunting for the control.
export function Palette(props: {
  ws: Workspace
  onClose: () => void
  onSettings: () => void
  onTogglePanel: () => void
  onShortcuts: () => void
  onLibrary: () => void
}) {
  const ws = props.ws
  const [query, setQuery] = createSignal("")
  const [cursor, setCursor] = createSignal(0)
  let input!: HTMLInputElement
  onMount(() => input.focus())
  // Archived threads are only reachable from here, so they are looked up each time.
  const [archived] = createResource(() => ws.archived())

  const entries = createMemo<Entry[]>(() => {
    const current = ws.current()
    const list: Entry[] = [
      { id: "new", label: "New thread", icon: "plus", group: "Do", run: () => ws.select(NEW) },
      { id: "settings", label: "Settings", icon: "gear", group: "Do", run: props.onSettings },
      { id: "shortcuts", label: "Keyboard shortcuts", icon: "keyboard", group: "Do", run: props.onShortcuts },
      { id: "library", label: "Connections, skills and memory", icon: "plug", group: "Do", run: props.onLibrary },
    ]
    for (const [theme, label, icon] of [
      ["light", "Use light appearance", "sun"],
      ["dark", "Use dark appearance", "moon"],
      ["system", local("Match macOS appearance"), "monitor"],
    ] as const)
      list.push({
        id: `theme:${theme}`,
        label,
        icon,
        group: "Do",
        run: () => void chooseAppearance(theme),
      })
    if (current) {
      list.push(
        { id: "panel", label: "Show or hide files and changes", icon: "panel", group: "Do", run: props.onTogglePanel },
        { id: "fork", label: "Duplicate this thread", icon: "copy", group: "Do", run: () => void ws.fork(current.id) },
      )
      if (ws.busy(current.id))
        list.push({ id: "stop", label: "Stop this thread", icon: "stop", group: "Do", run: () => ws.stop(current.id) })
      // A person's agents are reached through the Agents tab, so handing work over
      // mid-thread offers the built-in roles only.
      for (const agent of pickableRoles(ws.catalog().agents).filter((agent) => !isOwnAgent(agent.id)))
        if (agent.id !== (current.agent ?? "build"))
          list.push({
            id: `role:${agent.id}`,
            label: `Hand over to ${roleLabel(agent.id)}`,
            icon: "person",
            group: "Do",
            run: () => void ws.setThreadRole(current.id, agent.id),
          })
    }
    for (const session of [...ws.sessions.list].sort((a, b) => b.time.updated - a.time.updated))
      list.push({
        id: session.id,
        label: ws.threadTitle(session.id),
        find: session.location.directory,
        detail: relativeTime(session.time.updated),
        icon: ws.kind(session),
        group: "Threads",
        run: () => ws.select(session.id),
      })
    for (const session of archived.error ? [] : (archived.latest ?? []))
      list.push({
        id: `archived:${session.id}`,
        label: `Bring back: ${session.title ?? "Untitled thread"}`,
        detail: "archived",
        icon: "work",
        group: "Archived",
        run: () => void ws.restore(session.id),
      })
    // Models only show once asked for; there are too many to list unprompted.
    if (query().trim().length > 1)
      for (const model of ws.catalog().models)
        list.push({
          id: `model:${model.providerID}/${model.id}`,
          label: `Use ${model.name}`,
          detail: model.providerID,
          icon: "check",
          group: "Models",
          run: () => {
            const ref = { id: model.id, providerID: model.providerID }
            if (current) void ws.setThreadModel(current.id, ref)
            else ws.preferModel(ref)
          },
        })
    return list
  })
  const shown = createMemo(() =>
    (query().trim()
      ? entries().filter((entry) => matches(`${entry.label} ${entry.find ?? ""}`, query()))
      : entries()
    ).slice(0, 40),
  )

  function run(entry: Entry | undefined) {
    if (!entry) return
    props.onClose()
    entry.run()
  }

  return (
    <div class="overlay" onMouseDown={props.onClose}>
      <div
        class="dialog palette"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onClose()
          else if (event.key === "ArrowDown") {
            event.preventDefault()
            setCursor((cursor() + 1) % Math.max(1, shown().length))
          } else if (event.key === "ArrowUp") {
            event.preventDefault()
            setCursor((cursor() - 1 + shown().length) % Math.max(1, shown().length))
          } else if (event.key === "Enter") {
            event.preventDefault()
            run(shown()[cursor()])
          }
        }}
      >
        <input
          ref={input}
          class="palette-input"
          placeholder="Go to a thread, or do something"
          value={query()}
          onInput={(event) => {
            setQuery(event.currentTarget.value)
            setCursor(0)
          }}
        />
        <div class="palette-list">
          <For each={shown()}>
            {(entry, index) => (
              <>
                <Show when={entry.group !== shown()[index() - 1]?.group}>
                  <div class="popover-group">{entry.group}</div>
                </Show>
                <button
                  class="popover-item"
                  classList={{ active: index() === cursor() }}
                  ref={(element) => {
                    createMemo(() => index() === cursor() && element.scrollIntoView({ block: "nearest" }))
                  }}
                  onMouseMove={() => setCursor(index())}
                  onClick={() => run(entry)}
                >
                  <Icon name={entry.icon} size={14} />
                  <span class="popover-label">{entry.label}</span>
                  <Show when={entry.detail}>
                    <span class="popover-aside">{entry.detail}</span>
                  </Show>
                </button>
              </>
            )}
          </For>
          <Show when={shown().length === 0}>
            <div class="popover-empty">Nothing matches</div>
          </Show>
        </div>
      </div>
    </div>
  )
}
