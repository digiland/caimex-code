import { createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import type { AssistantMessage, LearnedEntry, Rating, ToolPart } from "../api"
import { Icon } from "../icons"

// What the assistant learned in a reply, shown under it: each fact it saved about the
// person, note it made about how they like things done, method it wrote down as a skill,
// and the lesson taken from a 👎 note. Learning saves itself (memory and skills live in
// caimex-work, which also learns on its own after each message: its journal is passed
// in); this is where the person sees it and takes back what they don't want.

export type Learned =
  | { kind: "memory"; store: "user" | "notes" | "project"; text: string; directory?: string }
  | { kind: "skill"; name: string; description: string }
  | { kind: "feedback"; text: string }

// The tools may come namespaced by the plugin ("caimex-work_memory"); the name ends the same.
const isTool = (part: ToolPart, name: string) => part.name === name || part.name.endsWith(`_${name}`)

export function learnedIn(
  steps: AssistantMessage[],
  rating: Rating | undefined,
  journal: LearnedEntry[] = [],
  asks: string[] = [],
): Learned[] {
  const found: Learned[] = []
  for (const step of steps)
    for (const part of step.content) {
      if (part.type !== "tool" || part.state.status !== "completed") continue
      const input = (part.state.input ?? {}) as Record<string, unknown>
      if (isTool(part, "memory") && (input.action === "add" || input.action === "replace")) {
        const text = typeof input.text === "string" ? input.text.replace(/\s+/g, " ").trim() : ""
        const store = input.store === "user" ? "user" : input.store === "project" ? "project" : "notes"
        if (text) found.push({ kind: "memory", store, text })
      }
      if (isTool(part, "save_skill") && typeof input.name === "string")
        found.push({
          kind: "skill",
          name: input.name,
          description: typeof input.description === "string" ? input.description : input.name,
        })
    }
  const known = (text: string) => found.some((item) => item.kind !== "skill" && same(item.text, text))
  for (const entry of journal) {
    if (!asks.includes(entry.messageID)) continue
    if (entry.kind === "memory" && !known(entry.text))
      found.push({ kind: "memory", store: entry.store, text: entry.text, directory: entry.directory })
    if (entry.kind === "skill" && !found.some((item) => item.kind === "skill" && item.name === entry.name))
      found.push({ kind: "skill", name: entry.name, description: entry.description })
  }
  if (rating?.rating === "down" && rating.note) found.push({ kind: "feedback", text: lessonOf(rating.note) })
  return found
}

// A 👎 note, as the line the assistant reads in its notes from then on.
export const lessonOf = (note: string) => `Feedback on a reply: ${note.replace(/\s+/g, " ").trim()}`

// Memory as it stands, to add or take back one line.
async function edit(store: "user" | "notes" | "project", change: (entries: string[]) => string[], directory?: string) {
  const memory = await window.caimex.memory.read(directory)
  await window.caimex.memory.write(store, change(memory.stores[store] ?? []), directory)
}
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export const remember = (store: "user" | "notes" | "project", text: string, directory?: string) =>
  edit(store, (entries) => (entries.some((entry) => same(entry, text)) ? entries : [...entries, text]), directory)
export const forget = (store: "user" | "notes" | "project", text: string, directory?: string) =>
  edit(store, (entries) => entries.filter((entry) => !same(entry, text)), directory)

const LABEL: Record<Learned["kind"] | "user" | "project", string> = {
  user: "About you",
  project: "This folder",
  memory: "How you like it",
  skill: "A method",
  feedback: "From your feedback",
}

export function LearnedNotes(props: { items: Learned[]; workRoot?: string; directory?: string }) {
  // What is still remembered: an entry since removed or replaced reads as forgotten.
  const [memory, { refetch }] = createResource(
    () => (props.items.some((item) => item.kind !== "skill") ? (props.directory ?? "") : false),
    () => window.caimex.memory.read(props.directory),
  )
  onCleanup(window.caimex.memory.onChange(() => void refetch()))
  const [removed, setRemoved] = createSignal<ReadonlySet<string>>(new Set())
  const keyOf = (item: Learned) => (item.kind === "skill" ? `skill:${item.name}` : `${item.kind}:${item.text}`)
  const kept = (item: Learned) => {
    if (removed().has(keyOf(item))) return false
    if (item.kind === "skill") return true
    const stores = memory.latest?.stores
    if (!stores) return true
    const list = item.kind === "feedback" ? stores.notes : stores[item.store]
    return (list ?? []).some((entry) => same(entry, item.text))
  }
  const undo = async (item: Learned) => {
    try {
      if (item.kind === "skill") {
        if (!props.workRoot) return
        await window.caimex.removeLearnedSkill(`${props.workRoot}/.skills/${item.name}.md`)
      } else {
        const store = item.kind === "feedback" ? "notes" : item.store
        const dir = item.kind === "memory" && item.store === "project" ? (item.directory ?? props.directory) : undefined
        await forget(store, item.text, dir)
      }
      setRemoved(new Set([...removed(), keyOf(item)]))
      void refetch()
    } catch {
      // It stays as it was; the Library's Memory and Skills pages can change it too.
    }
  }
  const items = createMemo(() => props.items)

  return (
    <Show when={items().length}>
      <section class="learned" aria-label="What it learned" data-ui="learned">
        <For each={items()}>
          {(item) => (
            <div class="learned-item" classList={{ gone: !kept(item) }}>
              <Icon name={item.kind === "skill" ? "book" : item.kind === "feedback" ? "thumbdown" : "bulb"} size={13} />
              <span class="learned-kind">
                {item.kind === "memory" && item.store === "user"
                  ? LABEL.user
                  : item.kind === "memory" && item.store === "project"
                    ? LABEL.project
                    : LABEL[item.kind]}
              </span>
              <span class="learned-text" title={item.kind === "skill" ? item.description : item.text}>
                {item.kind === "skill"
                  ? `${item.name.replace(/-/g, " ")}: ${item.description}`
                  : item.kind === "feedback"
                    ? item.text.replace(/^Feedback on a reply: /, "")
                    : item.text}
              </span>
              <Show
                when={kept(item)}
                fallback={<span class="learned-state">Forgotten</span>}
              >
                <button class="link-button learned-undo" title="Forget this" onClick={() => void undo(item)}>
                  Undo
                </button>
              </Show>
            </div>
          )}
        </For>
      </section>
    </Show>
  )
}
