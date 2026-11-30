import { createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import type { Session, Theme } from "../api"
import { folderName, matches, relativeTime, tidyPath } from "../format"
import { Icon, type IconName } from "../icons"
import { KINDS } from "../threads"
import { prefs } from "../prefs"
import { NEW, type Workspace } from "../workspace"
import { AgentList } from "./agents-page"
import type { LibraryTab } from "./library"
import { CaimexMark } from "./sign-in"
import { Menu } from "./menu"
import type { Section } from "./settings"
import { keys, local } from "../keys"

const DAY = 86_400_000

// Three tabs, one list each (Chat, Code, Agents). Threads that want something from you
// come first, then the ones still working. After that Chat falls into place by when it
// was last touched and Code by project, which is how people think about code.
export function Sidebar(props: {
  ws: Workspace
  theme: Theme
  onTheme: (theme: Theme) => void
  onSettings: (section?: Section) => void
  onLibrary: (tab?: LibraryTab) => void
  libraryOpen: boolean
  // Which Library section is showing, so its own row can look selected.
  libraryTab?: LibraryTab
  // A thread, a tab or New picked while the Library has the stage: give it back.
  onLeaveLibrary: () => void
  onNewAgent: () => void
  onDelete: (session: Session) => void
  updateReady?: { version: string }
}) {
  const ws = props.ws
  const [automations, { refetch: recheckAutomations }] = createResource(() =>
    ws.api()
      .automations()
      .catch(() => []),
  )
  const failing = () =>
    (automations.latest ?? []).filter((job) => job.status !== "done" && job.lastOutcome === "failed").length
  {
    const timer = setInterval(() => void recheckAutomations(), 5 * 60_000)
    onCleanup(() => clearInterval(timer))
  }
  const [query, setQuery] = createSignal("")
  // Search is a row in the menu; the field appears under it when it is asked for.
  const [searching, setSearching] = createSignal(false)
  let searchInput: HTMLInputElement | undefined
  const [renaming, setRenaming] = createSignal<string>()
  const [showArchived, setShowArchived] = createSignal(false)
  const [archived, { refetch: refetchArchived }] = createResource(
    () => (showArchived() ? ws.sessions.list.length : undefined),
    () => ws.archived(),
  )

  // Side chats live in their thread's side panel, not in the list.
  const inTab = (session: Session) => ws.kind(session) === ws.tab() && !ws.isSide(session.id)
  // A snoozed thread comes back early if it needs you or starts working.
  const asleep = (session: Session) =>
    !!ws.snoozedUntil(session.id) && !ws.waiting().has(session.id) && !ws.busy(session.id)
  const visible = createMemo(() =>
    ws.sessions.list.filter(
      (session) =>
        inTab(session) &&
        (query() ? matches(`${ws.threadTitle(session.id)} ${session.location.directory}`, query()) : !asleep(session)),
    ),
  )
  const sleeping = createMemo(() =>
    ws.sessions.list
      .filter((session) => inTab(session) && asleep(session))
      .sort((a, b) => ws.snoozedUntil(a.id)! - ws.snoozedUntil(b.id)!),
  )
  const [showSnoozed, setShowSnoozed] = createSignal(false)
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>((() => {
    try {
      return JSON.parse(localStorage.getItem("caimex-one:collapsed-projects") || "{}") as Record<string, boolean>
    } catch {
      return {}
    }
  })())
  // Until the person opens or closes one, only the folder in use and the two most
  // recently busy ones start open; forty open folders read as one long list.
  const openByDefault = (key: string) => key === ws.project() || recentProjects().slice(0, 3).includes(key)
  const toggleGroup = (key: string) => {
    const next = { ...collapsed(), [key]: !isCollapsed(key, true) }
    setCollapsed(next)
    try {
      localStorage.setItem("caimex-one:collapsed-projects", JSON.stringify(next))
    } catch {
      // keep in memory for this run
    }
  }
  const isCollapsed = (key: string, project?: boolean) =>
    !!project && !query() && (collapsed()[key] ?? !openByDefault(key))
  // Folders past the first few, and scratch folders under /tmp, wait behind "More folders".
  const [allFolders, setAllFolders] = createSignal(false)
  const scratch = (directory: string) => /^\/(private\/)?(tmp|var\/folders)\//.test(directory)
  const recentProjects = createMemo(() => {
    const seen: string[] = []
    for (const session of [...visible()].sort((a, b) => b.time.updated - a.time.updated))
      if (!seen.includes(session.location.directory)) seen.push(session.location.directory)
    return seen
  })
  const FOLDERS_SHOWN = 8
  const keptFolders = createMemo(() => {
    const kept = new Set<string>()
    const current = ws.project()
    if (current) kept.add(current)
    for (const directory of recentProjects()) {
      if (query() || allFolders()) kept.add(directory)
      else if (!scratch(directory) && kept.size - (current ? 1 : 0) < FOLDERS_SHOWN) kept.add(directory)
    }
    return kept
  })
  const hiddenFolders = () => recentProjects().filter((directory) => !keptFolders().has(directory)).length
  // Something in the other tab wants you: say so on its tab.
  const elsewhere = (kind: string) =>
    ws.sessions.list.filter((session) => ws.kind(session) === kind && ws.waiting().has(session.id)).length

  const groups = createMemo(() => {
    const now = Date.now()
    const today = new Date().setHours(0, 0, 0, 0)
    const sorted = [...visible()].sort((a, b) => b.time.updated - a.time.updated)
    const needs = sorted.filter((session) => ws.waiting().has(session.id))
    const working = sorted.filter((session) => !ws.waiting().has(session.id) && ws.busy(session.id))
    const pinned = sorted
      .filter((session) => !needs.includes(session) && !working.includes(session) && ws.marks.pinned[session.id])
      .sort((a, b) => ws.marks.pinned[a.id] - ws.marks.pinned[b.id])
    const rest = sorted.filter(
      (session) => !needs.includes(session) && !working.includes(session) && !pinned.includes(session),
    )
    const groups: { key: string; label: string; title?: string; list: Session[]; alert?: boolean; project?: boolean }[] = [
      { key: "needs", label: "Needs you", list: needs, alert: true },
      { key: "working", label: "Working", list: working },
      { key: "pinned", label: "Pinned", list: pinned },
    ]
    if (ws.tab() === "code") {
      const byProject = new Map<string, Session[]>()
      for (const session of rest) {
        const list = byProject.get(session.location.directory) ?? []
        list.push(session)
        byProject.set(session.location.directory, list)
      }
      for (const [directory, list] of byProject) {
        if (!keptFolders().has(directory)) continue
        groups.push({
          key: directory,
          label: folderName(directory),
          title: tidyPath(directory, ws.places()?.home),
          list,
          project: true,
        })
      }
    } else {
      const buckets: [string, Session[]][] = [
        ["Today", []],
        ["Yesterday", []],
        ["This week", []],
        ["Earlier", []],
      ]
      for (const session of rest) {
        const at = session.time.updated
        const index = at >= today ? 0 : at >= today - DAY ? 1 : now - at < 7 * DAY ? 2 : 3
        buckets[index][1].push(session)
      }
      for (const [label, list] of buckets) groups.push({ key: label, label, list })
    }
    return groups.filter((group) => group.list.length > 0)
  })

  const automationsRow = () => (
    <button
      class="sidebar-menu-row"
      classList={{ current: props.libraryOpen && props.libraryTab === "scheduled" }}
      title="Prompts, commands and scripts that run on a schedule or an event"
      onClick={() => props.onLibrary("scheduled")}
    >
      <Icon name="clock" size={16} />
      <span>Automations</span>
      <Show when={failing() > 0}>
        <span class="sidebar-badge alert" title={`${failing()} failed last time`}>
          {failing()}
        </span>
      </Show>
    </button>
  )

  return (
    <aside
      class="sidebar"
      data-ui="sidebar"
      ref={(element) =>
        element.addEventListener(
          "click",
          (event) => {
            if (!props.libraryOpen) return
            const target = event.target as HTMLElement
            if (target.closest("[data-ui=thread-row], [role=tab], .new-row, .new-thread, .project-group-add"))
              props.onLeaveLibrary()
          },
          true,
        )
      }
    >
      <div class="drag sidebar-top" />
      <div class="sidebar-head">
        <div class="tabs" data-ui="tabs" role="tablist">
          <For each={[...KINDS, { id: "agents" as const, label: "Agents" }]}>
            {(kind) => (
              <button
                role="tab"
                aria-selected={ws.tab() === kind.id}
                onClick={() => {
                  ws.setTab(kind.id)
                  if (kind.id === "agents") return ws.focusAgent(ws.agentFocus() ?? "build")
                  // Show this tab's start page, not a thread from the other one.
                  const open = ws.current()
                  if (open && ws.kind(open) !== kind.id) ws.select(NEW)
                }}
              >
                {kind.label}
                <Show when={ws.tab() !== kind.id && elsewhere(kind.id) > 0}>
                  <span class="tab-alert" title="Waiting on you" />
                </Show>
              </button>
            )}
          </For>
        </div>
      </div>
      <Show when={ws.waiting().size > 0}>
        <button
          class="needs-you"
          onClick={() => props.onLibrary("approvals")}
        >
          <span class="needs-you-dot" />
          <span>
            {ws.waiting().size} {ws.waiting().size === 1 ? "thread needs" : "threads need"} you
          </span>
          <Icon name="right" size={12} />
        </button>
      </Show>
      <Show when={ws.tab() !== "agents"} fallback={<AgentList ws={ws} onNew={props.onNewAgent} extra={automationsRow()} />}>
        <>
          <div class="sidebar-head">
            <nav class="sidebar-menu" aria-label="Chat">
              <button
                class="sidebar-menu-row new-row"
                classList={{ current: ws.selected() === NEW && !props.libraryOpen }}
                onClick={() => ws.select(NEW)}
              >
                <Icon name="plus" size={16} />
                <span>{ws.tab() === "code" ? "New code thread" : "New chat"}</span>
                <kbd>{keys("⌘N")}</kbd>
              </button>
              <button
                class="sidebar-menu-row"
                classList={{ on: searching() }}
                onClick={() => {
                  const next = !searching()
                  setSearching(next)
                  if (next) queueMicrotask(() => searchInput?.focus())
                  else setQuery("")
                }}
              >
                <Icon name="search" size={16} />
                <span>Search</span>
              </button>
              {automationsRow()}
            </nav>
            <Show when={searching()}>
              <label class="search">
                <Icon name="search" size={14} />
                <input
                  ref={searchInput}
                  placeholder={ws.tab() === "code" ? "Find a code thread" : "Find a chat"}
                  value={query()}
                  onInput={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setQuery("")
                      setSearching(false)
                    }
                  }}
                />
              </label>
            </Show>
          </div>

          <nav class="threads" data-ui="thread-list">
            <For each={groups()}>
              {(group) => {
                const open = () => !isCollapsed(group.key, group.project)
                return (
                  <section>
                    <Show
                      when={group.project}
                      fallback={
                        <h3 classList={{ alert: group.alert }} title={group.title}>
                          {group.label}
                        </h3>
                      }
                    >
                      <div class="project-group-row">
                        <button
                          class="project-group-head"
                          aria-expanded={open()}
                          title={group.title}
                          onClick={() => toggleGroup(group.key)}
                        >
                          <Icon name={open() ? "chevron" : "right"} size={11} />
                          <span class="truncate">{group.label}</span>
                          <span class="project-group-count">{group.list.length}</span>
                        </button>
                        <button
                          class="project-group-add"
                          title={`New code thread in ${group.label}`}
                          aria-label={`New code thread in ${group.label}`}
                          onClick={() => {
                            ws.chooseProject(group.key)
                            ws.select(NEW)
                          }}
                        >
                          <Icon name="plus" size={12} />
                        </button>
                      </div>
                    </Show>
                    <Show when={open()}>
                      <For each={group.list}>
                        {(session) => (
                          <Row
                            ws={ws}
                            session={session}
                            renaming={renaming() === session.id}
                            onRename={() => setRenaming(session.id)}
                            onRenamed={() => setRenaming(undefined)}
                            onDelete={() => props.onDelete(session)}
                          />
                        )}
                      </For>
                    </Show>
                  </section>
                )
              }}
            </For>
            <Show when={ws.tab() === "code" && (hiddenFolders() > 0 || allFolders()) && !query()}>
              <button class="archived-toggle" onClick={() => setAllFolders(!allFolders())}>
                <Icon name={allFolders() ? "chevron" : "right"} size={11} />
                {allFolders() ? "Fewer folders" : "More folders"}
                <Show when={!allFolders()}>
                  <span class="count">{hiddenFolders()}</span>
                </Show>
              </button>
            </Show>
            <Show when={sleeping().length}>
              <button class="archived-toggle" onClick={() => setShowSnoozed(!showSnoozed())}>
                <Icon name={showSnoozed() ? "chevron" : "right"} size={11} />
                Snoozed
                <span class="count">{sleeping().length}</span>
              </button>
              <Show when={showSnoozed()}>
                <For each={sleeping()}>
                  {(session) => (
                    <div class="row archived">
                      <span class="row-text">
                        <span class="row-title">{ws.threadTitle(session.id)}</span>
                        <span class="row-where">until {until(ws.snoozedUntil(session.id)!)}</span>
                      </span>
                      <button
                        class="ghost restore"
                        title="Back in the list now"
                        onClick={() => ws.snooze(session.id, undefined)}
                      >
                        Wake
                      </button>
                    </div>
                  )}
                </For>
              </Show>
            </Show>
            <Show when={ws.sessions.loaded}>
              <button class="archived-toggle" onClick={() => setShowArchived(!showArchived())}>
                <Icon name={showArchived() ? "chevron" : "right"} size={11} />
                Archived
              </button>
              <Show when={showArchived()}>
                <For
                  each={(archived.latest ?? []).filter((session) => ws.kind(session) === ws.tab())}
                  fallback={<p class="empty small">Nothing archived here.</p>}
                >
                  {(session) => (
                    <div class="row archived">
                      <span class="row-text">
                        <span class="row-title">{session.title ?? "Untitled"}</span>
                      </span>
                      <button
                        class="ghost restore"
                        title="Bring it back"
                        onClick={() => void ws.restore(session.id).then(() => refetchArchived())}
                      >
                        Restore
                      </button>
                    </div>
                  )}
                </For>
              </Show>
            </Show>
            <Show when={ws.sessions.loaded && visible().length === 0}>
              <p class="empty">
                {query()
                  ? "Nothing matches."
                  : ws.tab() === "code"
                    ? "No code threads yet. Pick a project and ask for something."
                    : "No chats yet. Ask for something to begin."}
              </p>
            </Show>
          </nav>
        </>
      </Show>

      <nav class="sidebar-menu library-link" aria-label="Library">
        <button
          class="sidebar-menu-row"
          classList={{ current: props.libraryOpen && props.libraryTab !== "scheduled" }}
          title="Artifacts, projects, connections, skills and memory"
          onClick={() => props.onLibrary()}
        >
          <Icon name="book" size={16} />
          <span>Library</span>
          <kbd>{keys("⌘L")}</kbd>
        </button>
      </nav>
      <Show when={props.updateReady}>
        {(ready) => (
          <button
            class="update-banner"
            onClick={() => void window.caimex.update.install()}
            title="Restart Caimex One to finish installing the update"
          >
            <Icon name="download" size={14} />
            <span class="truncate">Update ready (v{ready().version}) — Restart</span>
          </button>
        )}
      </Show>
      <div class="sidebar-foot">
        {/* One menu for who you are and how it looks; the gear beside it is everything else. */}
        <Menu
          class="account-chip"
          side="up"
          align="left"
          title="Account and appearance"
          items={[
            ...(ws.signedIn() === false
              ? [{ id: "sign-in", label: "Sign in to Caimex", group: "Account" }]
              : [
                  {
                    id: "account",
                    label: "Account settings",
                    detail: ws.account()?.label,
                    aside: keys("⌘,"),
                    group: "Account",
                  },
                  { id: "sign-out", label: "Sign out", group: "Account", danger: true },
                ]),
            { id: "light", label: "Light", checked: props.theme === "light", group: "Appearance" },
            { id: "dark", label: "Dark", checked: props.theme === "dark", group: "Appearance" },
            { id: "system", label: local("Match macOS"), checked: props.theme === "system", group: "Appearance" },
          ]}
          onPick={(id) => {
            if (id === "sign-in") return void ws.signIn()
            if (id === "account") return props.onSettings("account")
            if (id === "sign-out") return ws.signOut()
            props.onTheme(id as Theme)
          }}
        >
          <span class="account-mark" classList={{ off: ws.signedIn() === false }}>
            <CaimexMark size={28} />
          </span>
          <span class="account-text">
            <span class="account-name truncate">{prefs.accountName.trim() || "Caimex"}</span>
            <span class="account-state">
              {ws.signedIn() ? "Signed in" : ws.signedIn() === false ? "Sign in" : "Checking…"}
            </span>
          </span>
        </Menu>
        <button class="foot-button icon" onClick={() => props.onSettings()} title={keys("Settings (⌘,)")}>
          <Icon name="gear" size={15} />
        </button>
      </div>
    </aside>
  )
}

function Row(props: {
  ws: Workspace
  session: Session
  renaming: boolean
  onRename: () => void
  onRenamed: () => void
  onDelete: () => void
}) {
  const ws = props.ws
  const id = () => props.session.id
  const kind = () => ws.kind(props.session)
  // In Code the project is the group heading, so the row doesn't repeat it.
  const where = () => undefined as string | undefined

  const goal = () => {
    const state = ws.goals[id()]?.state
    return state === "active" ? "goal" : state === "blocked" ? "goal blocked" : state === "paused" ? "goal paused" : ""
  }

  function commit(value: string) {
    props.onRenamed()
    const title = value.trim()
    if (title && title !== ws.threadTitle(id())) void ws.rename(id(), title)
  }

  return (
    <div
      class="row"
      data-ui="thread-row"
      classList={{ current: ws.selected() === id(), unread: ws.unread().has(id()) }}
      onClick={() => ws.select(id())}
      onDblClick={props.onRename}
    >
      <span class="row-mark">
        <Show
          when={ws.busy(id()) || ws.waiting().has(id())}
          fallback={<Icon name={ws.marks.pinned[id()] ? "pin" : ws.goals[id()] ? "flag" : kind()} size={14} />}
        >
          <span class="pulse" classList={{ waiting: ws.waiting().has(id()) }} />
        </Show>
      </span>
      <span class="row-text">
        <Show
          when={!props.renaming}
          fallback={
            <input
              class="row-rename"
              value={ws.threadTitle(id())}
              ref={(element) => queueMicrotask(() => element.select())}
              onClick={(event) => event.stopPropagation()}
              onBlur={(event) => commit(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit(event.currentTarget.value)
                if (event.key === "Escape") props.onRenamed()
              }}
            />
          }
        >
          <button
            class="row-open"
            onClick={(event) => {
              event.stopPropagation()
              ws.select(id())
            }}
          >
            <span class="row-title">{ws.threadTitle(id())}</span>
          </button>
        </Show>
        <Show when={where() || goal()}>
          <span class="row-where">{[goal(), where()].filter(Boolean).join(" · ")}</span>
        </Show>
      </span>
      <span class="row-age">{relativeTime(props.session.time.updated)}</span>
      <span class="row-menu" onClick={(event) => event.stopPropagation()}>
        <Menu
          class="ghost"
          align="right"
          title="More"
          items={[
            ws.marks.pinned[id()] ? { id: "unpin", label: "Unpin" } : { id: "pin", label: "Pin to the top" },
            { id: "snooze-hour", label: "Snooze for an hour" },
            { id: "snooze-tomorrow", label: "Snooze until tomorrow", detail: "9 in the morning" },
            { id: "snooze-week", label: "Snooze until next week", detail: "Monday, 9 in the morning" },
            { id: "rename", label: "Rename" },
            { id: "fork", label: "Duplicate" },
            { id: "reveal", label: local("Show folder in Finder") },
            { id: "archive", label: "Archive" },
            { id: "delete", label: "Delete…", danger: true },
          ]}
          onPick={(action) => {
            if (action === "pin" || action === "unpin") ws.pin(id(), action === "pin")
            if (action.startsWith("snooze-")) ws.snooze(id(), wakeAt(action.slice(7) as "hour" | "tomorrow" | "week"))
            if (action === "rename") props.onRename()
            if (action === "fork") void ws.fork(id())
            if (action === "reveal") void window.caimex.reveal(props.session.location.directory)
            if (action === "archive") void ws.archive(id())
            if (action === "delete") props.onDelete()
          }}
        >
          <Icon name="more" size={14} />
        </Menu>
      </span>
    </div>
  )
}

// When a snooze ends.
function wakeAt(choice: "hour" | "tomorrow" | "week") {
  const at = new Date()
  if (choice === "hour") return at.getTime() + 60 * 60 * 1000
  at.setHours(9, 0, 0, 0)
  if (choice === "tomorrow") at.setDate(at.getDate() + 1)
  else at.setDate(at.getDate() + ((8 - at.getDay()) % 7 || 7))
  return at.getTime()
}

function until(at: number) {
  const when = new Date(at)
  return when.toDateString() === new Date().toDateString()
    ? when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : when.toLocaleDateString([], { weekday: "short", hour: "numeric" })
}
