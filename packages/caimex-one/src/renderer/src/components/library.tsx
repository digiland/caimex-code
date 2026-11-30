import { createMemo, createResource, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import type { Api, Model, Session, Skill } from "../api"
import { Approvals } from "./approvals"
import { Artifacts, Projects } from "./browse"
import { Failed, Placeholder } from "./list-state"
import { Connections } from "./connections"
import { Scheduled } from "./scheduled"
import type { Workspace } from "../workspace"
import { matches, tidyPath } from "../format"
import { Icon, type IconName } from "../icons"

export type LibraryTab =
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
const ALL = [...SECTIONS.flatMap((section) => section.tabs), AUTOMATIONS]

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
}) {
  const current = () => ALL.find((tab) => tab.id === props.tab) ?? ALL[0]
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
                      classList={{ current: props.tab === tab.id }}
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
            <div class="library-heading">
              <h1>{current().label}</h1>
              <p>{current().about}</p>
            </div>
            <Switch>
              <Match when={props.tab === "approvals"}>
                <Approvals ws={props.ws} onOpen={props.onOpen} />
              </Match>
              <Match when={props.tab === "artifacts"}>
                <Artifacts ws={props.ws} api={props.api} onOpen={props.onOpenMade} />
              </Match>
              <Match when={props.tab === "projects"}>
                <Projects ws={props.ws} onOpen={props.onOpenMade} />
              </Match>
              <Match when={props.tab === "skills"}>
                <Skills api={props.api} directory={props.directory} home={props.home} />
              </Match>
              <Match when={props.tab === "memory"}>
                <Memory directory={props.directory} home={props.home} />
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
