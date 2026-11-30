import { createMemo, createResource, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import type { Api, Model, Session, Skill } from "../api"
import { Approvals } from "./approvals"
import { Artifacts, Projects } from "./browse"
import { Failed, Placeholder } from "./list-state"
import { Connections } from "./connections"
import { describeTrigger, Scheduled } from "./scheduled"
import { NEW, type Workspace } from "../workspace"
import { local } from "../keys"
import { folderName, matches, relativeTime, tidyPath } from "../format"
import { Icon, type IconName } from "../icons"

export type LibraryTab =
  | "project"
  | "approvals"
  | "artifacts"
  | "projects"
  | "scheduled"
  | "connections"
  | "skills"
  | "memory"

// Everything that isn't a conversation, in one page beside the threads: what needs the
// person, what the threads made and where, what runs on its own, and what the assistant
// can reach, knows how to do and remembers. It takes the stage the way Agents does,
// rather than floating over a thread.
const SECTIONS: { title: string; tabs: { id: LibraryTab; label: string; icon: IconName; about: string }[] }[] = [
  {
    title: "Work",
    tabs: [
      { id: "approvals", label: "Needs you", icon: "shield", about: "Questions and permission requests from your threads." },
      { id: "artifacts", label: "Artifacts", icon: "copy", about: "Reports, images, designs and files your threads made." },
      { id: "projects", label: "Projects", icon: "folder", about: "Every folder a thread has worked in." },
    ],
  },
  {
    title: "Assistant",
    tabs: [
      { id: "connections", label: "Connections", icon: "plug", about: "Model accounts and the tools the assistant can use." },
      { id: "skills", label: "Skills", icon: "brain", about: "What the assistant knows how to do, including what it learned." },
      { id: "memory", label: "Memory", icon: "pen", about: "What the assistant remembers between conversations." },
    ],
  },
]
// Automations has a sidebar row of its own and opens on its own screen (no Library
// menu beside it); it shares this page's frame only to reuse its plumbing.
const AUTOMATIONS = {
  id: "scheduled" as const,
  label: "Automations",
  icon: "clock" as IconName,
  about: "Prompts, shell commands and Code Mode scripts that run on a schedule or an MCP event.",
}
const PROJECT = { id: "project" as const, label: "Project", icon: "folder" as IconName, about: "" }
const ALL = [...SECTIONS.flatMap((section) => section.tabs), AUTOMATIONS, PROJECT]
// The sections a project scopes: what it made, what needs you there, its skills and memory.
const SCOPED = new Set<LibraryTab>(["approvals", "artifacts", "skills", "memory"])

export function Library(props: {
  api: Api
  directory: string | undefined
  home?: string
  models: Model[]
  tab: LibraryTab
  onTab: (tab: LibraryTab) => void
  // Opened from an agent's profile: Automations starts a routine for this agent.
  agent?: { id: string; at: number }
  ws: Workspace
  sidebarOpen: boolean
  onToggleSidebar: () => void
  onOpen: (sessionID: string) => void
  // From Artifacts and Projects: a thread, and the piece to open in its Made panel.
  onOpenMade: (session: Session, path?: string) => void
  onChanged: () => void
  onClose: () => void
  // The project the Library is looking at: its page ("project") and the scope of the
  // sections that belong to a folder. Unset: all projects.
  project?: string
  onProject: (directory: string | undefined, open?: boolean) => void
  onAutomations: () => void
}) {
  const current = () => ALL.find((tab) => tab.id === props.tab) ?? ALL[0]
  // Folders the threads work in, newest first: the choices for the project switch.
  const folders = createMemo(() => {
    const seen = new Map<string, number>()
    for (const session of props.ws.sessions.list) {
      if (props.ws.isSide(session.id)) continue
      const at = seen.get(session.location.directory) ?? 0
      if (session.time.updated > at) seen.set(session.location.directory, session.time.updated)
    }
    return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([directory]) => directory)
  })
  const scope = () => (SCOPED.has(props.tab) ? props.project : undefined)
  const waiting = () => props.ws.waiting().size
  return (
    <div class="library-page" data-ui="library">
      <header class="thread-head drag">
        <Show when={!props.sidebarOpen}>
          <button class="ghost nodrag" title="Show threads" onClick={props.onToggleSidebar}>
            <Icon name="sidebar" />
          </button>
        </Show>
        <Show when={props.tab !== "scheduled"}>
          <span class="thread-title library-crumb">Library</span>
        </Show>
        <span class="spacer" />
        <button class="ghost nodrag" title="Close (Esc)" onClick={props.onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      <div class="library-layout">
        <Show when={props.tab !== "scheduled"}>
        <nav class="library-nav" aria-label="Library">
          <For each={SECTIONS}>
            {(section) => (
              <div class="library-nav-group">
                <span class="library-nav-title">{section.title}</span>
                <For each={section.tabs}>
                  {(tab) => (
                    <button
                      class="library-nav-row"
                      classList={{ current: props.tab === tab.id || (tab.id === "projects" && props.tab === "project") }}
                      aria-current={props.tab === tab.id ? "page" : undefined}
                      onClick={() => props.onTab(tab.id)}
                    >
                      <Icon name={tab.icon} size={15} />
                      <span>{tab.label}</span>
                      <Show when={tab.id === "approvals" && waiting() > 0}>
                        <span class="sidebar-badge">{waiting()}</span>
                      </Show>
                    </button>
                  )}
                </For>
              </div>
            )}
          </For>
        </nav>
        </Show>
        <div class="library-content">
          <div class="library-content-inner" classList={{ wide: props.tab === "scheduled" }}>
            <Show
              when={props.tab === "project" && props.project}
              fallback={
                <div class="library-heading" classList={{ scoped: SCOPED.has(props.tab) }}>
                  <div>
                    <h1>{current().label}</h1>
                    <p>{current().about}</p>
                  </div>
                  <Show when={SCOPED.has(props.tab)}>
                    <label class="project-switch">
                      <Icon name="folder" size={13} />
                      <select
                        aria-label="Project"
                        value={props.project ?? ""}
                        onChange={(event) => props.onProject(event.currentTarget.value || undefined)}
                      >
                        <option value="">All projects</option>
                        <For each={folders().slice(0, 30)}>
                          {(directory) => <option value={directory}>{folderName(directory)}</option>}
                        </For>
                      </select>
                    </label>
                  </Show>
                </div>
              }
            >
              {(directory) => (
                <div class="library-heading project-page-head">
                  <button class="link-button" onClick={() => props.onTab("projects")}>
                    ← Projects
                  </button>
                  <h1>{folderName(directory())}</h1>
                  <p class="mono">{tidyPath(directory(), props.home)}</p>
                  <div class="project-page-actions">
                    <button
                      class="button primary"
                      onClick={() => {
                        props.ws.chooseProject(directory())
                        props.ws.setTab("code")
                        props.ws.select(NEW)
                        props.onClose()
                      }}
                    >
                      New thread here
                    </button>
                    <button class="button quiet" onClick={() => void window.caimex.reveal(directory())}>
                      {local("Show in Finder")}
                    </button>
                  </div>
                </div>
              )}
            </Show>
            <Switch>
              <Match when={props.tab === "project" && props.project}>
                {(directory) => (
                  <ProjectPage
                    ws={props.ws}
                    api={props.api}
                    directory={directory()}
                    home={props.home}
                    onOpen={props.onOpen}
                    onOpenMade={props.onOpenMade}
                    onAutomations={props.onAutomations}
                  />
                )}
              </Match>
              <Match when={props.tab === "approvals"}>
                <Approvals ws={props.ws} onOpen={props.onOpen} only={scope()} />
              </Match>
              <Match when={props.tab === "artifacts"}>
                <Artifacts
                  ws={props.ws}
                  api={props.api}
                  onOpen={props.onOpenMade}
                  only={scope()}
                  onProject={(directory) => props.onProject(directory, true)}
                />
              </Match>
              <Match when={props.tab === "projects"}>
                <Projects ws={props.ws} onOpen={props.onOpenMade} onProject={(directory) => props.onProject(directory, true)} />
              </Match>
              <Match when={props.tab === "skills"}>
                <Skills api={props.api} directory={scope() ?? props.directory} home={props.home} />
              </Match>
              <Match when={props.tab === "memory"}>
                <Memory directory={scope() ?? props.directory} home={props.home} />
              </Match>
              <Match when={props.tab === "scheduled"}>
                <Scheduled ws={props.ws} onOpen={props.onOpen} agent={props.agent} />
              </Match>
              <Match when={props.tab === "connections"}>
                <Connections api={props.api} directory={props.directory} onChanged={props.onChanged} />
              </Match>
            </Switch>
          </div>
        </div>
      </div>
    </div>
  )
}

// One project, everything in it: its threads, what they made, the automations that work
// there, its folder memory and its skills. Reached from Projects, or from a project's
// heading in Artifacts.
function ProjectPage(props: {
  ws: Workspace
  api: Api
  directory: string
  home?: string
  onOpen: (sessionID: string) => void
  onOpenMade: (session: Session, path?: string) => void
  onAutomations: () => void
}) {
  const threads = createMemo(() =>
    props.ws.sessions.list
      .filter((session) => session.location.directory === props.directory && !props.ws.isSide(session.id))
      .sort((a, b) => b.time.updated - a.time.updated),
  )
  const [jobs] = createResource(
    () => props.directory,
    () =>
      props.ws
        .api()
        .automations()
        .catch(() => []),
  )
  const here = () => {
    const ids = new Set(threads().map((session) => session.id))
    return (jobs.latest ?? []).filter(
      (job) => job.directory === props.directory || (job.sessionID !== undefined && ids.has(job.sessionID)),
    )
  }
  const [showAll, setShowAll] = createSignal(false)
  return (
    <div class="project-page">
      <section class="project-section">
        <h2>
          Threads <span class="count">{threads().length}</span>
        </h2>
        <Show when={threads().length} fallback={<p class="empty small">No threads here yet.</p>}>
          <div class="project-threads">
            <For each={showAll() ? threads() : threads().slice(0, 8)}>
              {(session) => (
                <button class="project-thread" onClick={() => props.onOpen(session.id)}>
                  <Icon name={props.ws.kind(session) === "code" ? "code" : "chat"} size={14} />
                  <span class="truncate">{props.ws.threadTitle(session.id)}</span>
                  <span class="project-thread-time">{relativeTime(session.time.updated)}</span>
                </button>
              )}
            </For>
          </div>
          <Show when={threads().length > 8}>
            <button class="link-button" onClick={() => setShowAll(!showAll())}>
              {showAll() ? "Fewer" : `All ${threads().length} threads`}
            </button>
          </Show>
        </Show>
      </section>

      <section class="project-section">
        <h2>Made here</h2>
        <Artifacts ws={props.ws} api={props.api} onOpen={props.onOpenMade} only={props.directory} />
      </section>

      <section class="project-section">
        <h2>
          Automations <span class="count">{here().length}</span>
          <span class="spacer" />
          <button class="link-button" onClick={props.onAutomations}>
            Open Automations
          </button>
        </h2>
        <Show when={here().length} fallback={<p class="empty small">Nothing runs here on its own.</p>}>
          <div class="project-threads">
            <For each={here()}>
              {(job) => (
                <button class="project-thread" onClick={props.onAutomations}>
                  <Icon name="clock" size={14} />
                  <span class="truncate">{job.name}</span>
                  <span class="project-thread-time">
                    {job.lastOutcome === "failed" ? "failed" : job.status === "active" ? describeTrigger(job.trigger) : job.status}
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </section>

      <section class="project-section">
        <h2>Memory</h2>
        <Memory directory={props.directory} home={props.home} />
      </section>

      <section class="project-section">
        <h2>Skills</h2>
        <Skills api={props.api} directory={props.directory} home={props.home} />
      </section>
    </div>
  )
}

// Where a skill came from decides how it is shown and whether it can be removed here.
function originOf(skill: Skill) {
  const path = skill.path ?? skill.location ?? ""
  if (path.includes("/Caimex Work/.skills/")) return "learned"
  if (path.startsWith("/builtin/") || path.includes("/caimex-work/skills/")) return "built-in"
  return "installed"
}
const ORIGINS = [
  ["learned", "Learned while working", "Skills the assistant wrote for itself after working something out."],
  ["built-in", "Built in", ""],
  ["installed", "Installed", ""],
] as const

function summary(skill: Skill) {
  const text = (skill.content ?? "").replace(/^---[\s\S]*?---\s*/, "")
  const described = /^description:\s*(.+)$/m.exec(skill.content ?? "")?.[1]
  const line =
    described ??
    text
      .split("\n")
      .find((item) => item.trim() && !item.startsWith("#"))
      ?.trim() ??
    ""
  // Markdown and list marks read as noise in a one-line summary.
  return line
    .replace(/^[-*]\s+/, "")
    .replace(/[`*_]/g, "")
    .replace(/^["']|["']$/g, "")
    .trim()
}
// "write-brief" or "save_meeting_minutes" as a title: "Write brief", "Save meeting minutes".
const skillTitle = (name: string) => {
  const words = name.replace(/[_-]+/g, " ").trim()
  return words ? words[0].toUpperCase() + words.slice(1) : name
}

function Skills(props: { api: Api; directory: string | undefined; home?: string }) {
  const [query, setQuery] = createSignal("")
  const [open, setOpen] = createSignal<string>()
  const [skills, { refetch }] = createResource(
    () => props.directory ?? "",
    (directory) => (directory ? props.api.skills(directory) : Promise.resolve([] as Skill[])),
  )
  const list = () => (skills.error ? [] : (skills.latest ?? []))
  const shown = createMemo(() =>
    list().filter((skill) => !query() || matches(`${skill.name} ${summary(skill)}`, query())),
  )
  async function remove(skill: Skill) {
    await window.caimex.removeLearnedSkill(skill.path ?? "")
    // The service rebuilds its catalogue when the folder is loaded again.
    await props.api.reloadLocation(props.directory ?? "").catch(() => {})
    void refetch()
  }
  return (
    <>
      <label class="search wide">
        <Icon name="search" size={14} />
        <input placeholder="Find a skill" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
      </label>
      <Show when={skills.loading && !list().length}>
        <Placeholder label="Loading skills" />
      </Show>
      <Show when={skills.error}>
        <Failed what="Couldn't load skills from the Caimex service." onRetry={() => void refetch()} />
      </Show>
      <Show when={query() && !skills.loading && !shown().length}>
        <p class="empty">No skills match "{query()}".</p>
      </Show>
      <For each={ORIGINS}>
        {([origin, label, hint]) => {
          const group = () => shown().filter((skill) => originOf(skill) === origin)
          return (
            <Show when={group().length || (origin === "learned" && !query())}>
              <section class="lib-group">
                <h3>
                  {label} <span class="count">{group().length}</span>
                </h3>
                <Show when={hint}>
                  <p class="lib-hint">
                    {group().length
                      ? hint
                      : "None yet. After a task that takes real figuring out, the assistant saves how it did it here, and uses it next time."}
                  </p>
                </Show>
                <For each={group()}>
                  {(skill) => (
                    <div class="lib-item">
                      <button class="lib-row" onClick={() => setOpen(open() === skill.name ? undefined : skill.name)}>
                        <Icon name={open() === skill.name ? "chevron" : "right"} size={12} />
                        <span class="lib-name" title={skill.name}>
                          {skillTitle(skill.name)}
                        </span>
                        <span class="lib-detail">{summary(skill)}</span>
                      </button>
                      <Show when={open() === skill.name}>
                        <div class="lib-open">
                          <pre>{skill.content}</pre>
                          <div class="lib-actions">
                            <span class="lib-path">{tidyPath(skill.path ?? "", props.home)}</span>
                            <Show when={origin === "learned"}>
                              <button class="button quiet" onClick={() => void remove(skill)}>
                                Forget this skill
                              </button>
                            </Show>
                          </div>
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
              </section>
            </Show>
          )
        }}
      </For>
    </>
  )
}

function Memory(props: { directory: string | undefined; home?: string }) {
  const [memory, { refetch }] = createResource(
    () => props.directory ?? "",
    (directory) => window.caimex.memory.read(directory || undefined),
  )
  onMount(() => onCleanup(window.caimex.memory.onChange(() => void refetch())))
  const value = () => (memory.error ? undefined : memory.latest)
  async function save(store: "user" | "notes" | "project", entries: string[]) {
    await window.caimex.memory.write(store, entries, store === "project" ? props.directory : undefined)
    void refetch()
  }
  return (
    <Show
      when={value()}
      fallback={
        memory.error ? (
          <Failed what="Couldn't read the memory files." onRetry={() => void refetch()} />
        ) : (
          <Placeholder label="Loading memory" />
        )
      }
    >
      {(current) => (
        <>
          <div class="setting lib-switch">
            <span>
              {current().on
                ? "The assistant remembers what matters between conversations, and can change it as it goes."
                : "Memory is off: nothing is shown to the assistant and it can't save anything."}
            </span>
            <button
              class="button"
              onClick={() => void window.caimex.memory.switch(!current().on).then(() => refetch())}
            >
              {current().on ? "Turn off" : "Turn on"}
            </button>
          </div>
          <For
            each={
              [
                ["user", "About you", "Your name, role, preferences, what you are working toward."],
                ["notes", "Working notes", "Your setup, tools, conventions, and corrections you've made."],
              ] as const
            }
          >
            {([store, label, hint]) => (
              <MemoryStore
                label={label}
                hint={hint}
                entries={current().stores[store]}
                limit={current().limits?.[store] ?? (store === "user" ? 1500 : 2500)}
                onSave={(entries) => void save(store, entries)}
              />
            )}
          </For>
          <Show when={props.directory && current().stores.project !== undefined}>
            <MemoryStore
              label="This folder"
              hint={`Notes scoped to ${tidyPath(props.directory!, props.home)}.`}
              entries={current().stores.project!}
              limit={current().limits?.project ?? 2500}
              onSave={(entries) => void save("project", entries)}
            />
          </Show>
        </>
      )}
    </Show>
  )
}

// A note's box as tall as its text, so a long note shows whole.
const fit = (element: HTMLTextAreaElement) => {
  element.style.height = "auto"
  element.style.height = `${element.scrollHeight + 2}px`
}

function MemoryStore(props: {
  label: string
  hint: string
  entries: string[]
  limit: number
  onSave: (entries: string[]) => void
}) {
  const [draft, setDraft] = createSignal("")
  const used = () => props.entries.reduce((sum, entry) => sum + entry.length + 3, 0)
  const replace = (index: number, text: string) =>
    props.onSave(
      text.trim()
        ? props.entries.map((entry, position) => (position === index ? text : entry))
        : props.entries.filter((_, position) => position !== index),
    )
  return (
    <section class="lib-group">
      <div class="memory-head">
        <h3>
          {props.label} <span class="count">{props.entries.length}</span>
        </h3>
        <span class="memory-budget" classList={{ over: used() > props.limit }}>
          {used()} / {props.limit} chars
        </span>
      </div>
      <p class="lib-hint">{props.hint}</p>
      <For each={props.entries}>
        {(entry, index) => (
          <div class="memory-entry">
            <textarea
              class="field memory-text"
              rows={1}
              ref={(element) => queueMicrotask(() => fit(element))}
              onInput={(event) => fit(event.currentTarget)}
              value={entry}
              onChange={(event) => replace(index(), event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey) return
                event.preventDefault()
                event.currentTarget.blur()
              }}
            />
            <button class="ghost" title="Forget this" onClick={() => replace(index(), "")}>
              <Icon name="close" size={12} />
            </button>
          </div>
        )}
      </For>
      <div class="memory-entry">
        <input
          class="field"
          placeholder="Add something it should remember"
          value={draft()}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !draft().trim()) return
            props.onSave([...props.entries, draft().trim()])
            setDraft("")
          }}
        />
      </div>
    </section>
  )
}
