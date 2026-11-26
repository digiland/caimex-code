import { createMemo, createResource, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import type { Api, Model, Skill } from "../api"
import { Connections } from "./connections"
import { Scheduled } from "./scheduled"
import type { Workspace } from "../workspace"
import { matches, tidyPath } from "../format"
import { Icon } from "../icons"

export type LibraryTab = "connections" | "skills" | "memory" | "scheduled"

// What the assistant knows how to do, what it remembers, and what it can reach. All
// three grow on their own (it saves skills and memories as it works), so this is where
// the person sees that and corrects it.
const TABS: [LibraryTab, string][] = [
  ["connections", "Connections"],
  ["skills", "Skills"],
  ["memory", "Memory"],
  ["scheduled", "Automations"],
]

export function Library(props: {
  api: Api
  directory: string | undefined
  home?: string
  models: Model[]
  start?: LibraryTab
  // Opened from an agent's profile: Automations starts a routine for this agent.
  agent?: { id: string; at: number }
  ws: Workspace
  onOpen: (sessionID: string) => void
  onChanged: () => void
  onClose: () => void
}) {
  const [tab, setTab] = createSignal<LibraryTab>(props.start ?? "connections")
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
            <Match when={tab() === "skills"}>
              <Skills api={props.api} directory={props.directory} home={props.home} />
            </Match>
            <Match when={tab() === "memory"}>
              <Memory directory={props.directory} home={props.home} />
            </Match>
            <Match when={tab() === "scheduled"}>
              <Scheduled ws={props.ws} onOpen={props.onOpen} agent={props.agent} />
            </Match>
            <Match when={tab() === "connections"}>
              <Connections api={props.api} directory={props.directory} onChanged={props.onChanged} />
            </Match>
          </Switch>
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
  return (
    described ??
    text
      .split("\n")
      .find((line) => line.trim() && !line.startsWith("#"))
      ?.trim() ??
    ""
  )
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
        <p class="empty">Loading…</p>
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
                        <span class="lib-name">{skill.name}</span>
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
    <Show when={value()} fallback={<p class="empty">Loading…</p>}>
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
            <input
              class="field"
              value={entry}
              onChange={(event) => replace(index(), event.currentTarget.value)}
              onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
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
