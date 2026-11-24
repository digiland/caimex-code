import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import type { Plugin } from "@opencode/plugin"

// Memory and the learning loop, after Hermes. Short files of facts that ride along
// with every conversation: what the agent knows about the person, its own working notes
// about their setup, and project-scoped notes stored outside user repos. They are capped
// so they stay worth reading; when one fills up, entries are consolidated or merged
// rather than piling on. All are plain Markdown the person can read and edit (the desktop
// app shows them), and switching memory off is one file.

export type Store = "user" | "notes" | "project"
export type Generate = (input: { prompt: string }) => Promise<unknown>

export const LIMITS: Record<Store, number> = { user: 1500, notes: 2500, project: 2500 }
const TITLES: Record<"user" | "notes", string> = {
  user: "About the person you work with",
  notes: "Your own notes about their setup and how they like things done",
}

export const memoryDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex", "memory")

/** Where skills the agent writes are kept, alongside the work they came from. */
export function learnedSkillsDir() {
  return join(process.env.CAIMEX_WORK_ROOT || join(homedir(), "Caimex Work"), ".skills")
}

function canonicalDir(directory: string) {
  const resolved = resolve(directory)
  const trimmed = resolved.replace(/[\\/]+$/, "")
  return trimmed || resolved
}

function sha256Hex16(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16)
}

export function projectMemoryFile(directory: string) {
  return join(memoryDir(), "projects", `${sha256Hex16(canonicalDir(directory))}.md`)
}

function file(store: Store, directory?: string) {
  if (store === "project") return directory ? projectMemoryFile(directory) : undefined
  return join(memoryDir(), `${store}.md`)
}

// Present means memory is off: nothing is shown to the model and the tool refuses.
const offFile = () => join(memoryDir(), "off")
export const memoryOn = () => !existsSync(offFile())

// One entry per line, each a "- " bullet. Anything else in the file (a heading, blank
// lines) is left to the person and not counted as an entry.
export function entries(store: Store, directory?: string) {
  const path = file(store, directory)
  if (!path || !existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .filter(Boolean)
}

export function save(store: Store, list: string[], directory?: string) {
  const path = file(store, directory)
  if (!path) throw new Error("A folder is required for project memory.")
  mkdirSync(dirname(path), { recursive: true })
  const heading = store === "project" ? `Project notes (${canonicalDir(directory!)})` : TITLES[store]
  writeFileSync(path, `# ${heading}\n\n${list.map((entry) => `- ${entry}`).join("\n")}\n`)
}

// Facts the learner found (learn.ts): new lines added, changed ones replaced, nothing
// past the store's limit. Returns the lines that went in.
export function addEntries(store: Store, facts: ReadonlyArray<{ text: string; replaces?: string }>, directory?: string) {
  if (store === "project" && !directory) return []
  const list = entries(store, directory)
  const added: string[] = []
  for (const fact of facts) {
    if (list.some((entry) => entry.toLowerCase() === fact.text.toLowerCase())) continue
    const old = fact.replaces
      ? list.findIndex((entry) => entry.toLowerCase() === fact.replaces!.toLowerCase())
      : -1
    const next = old === -1 ? [...list, fact.text] : list.map((entry, index) => (index === old ? fact.text : entry))
    if (size(next) > LIMITS[store]) continue
    list.splice(0, list.length, ...next)
    added.push(fact.text)
  }
  if (added.length) save(store, list, directory)
  return added
}

const size = (list: string[]) => list.reduce((sum, entry) => sum + entry.length + 3, 0)

export function consolidatePrompt(store: Store, current: string[], incoming: string[], limit: number) {
  return [
    `You are consolidating the "${store}" memory store so it stays within its ${limit}-character budget (each entry counts its length plus 3 characters for "- " and newline).`,
    "Merge duplicate or overlapping entries, drop stale or redundant ones, and condense wording while preserving all important lasting facts.",
    "",
    "Current entries:",
    ...(current.length ? current.map((entry) => `- ${entry}`) : ["(none)"]),
    "",
    "New facts to integrate:",
    ...(incoming.length ? incoming.map((entry) => `- ${entry}`) : ["(none)"]),
    "",
    `Answer with JSON only: {"entries": ["...", ...]}. Every entry must be a concise single-line string, and the total serialized budget across all entries must be at most ${limit} characters.`,
  ].join("\n")
}

function parseJsonObject(text: string): unknown {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start === -1 || end <= start) return undefined
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown
  } catch {
    return undefined
  }
}

export async function consolidateEntries(
  store: Store,
  current: string[],
  incoming: string[],
  generate: Generate,
  directory?: string,
): Promise<string[]> {
  if (store === "project" && !directory) return current
  try {
    const result = (await generate({
      prompt: consolidatePrompt(store, current, incoming, LIMITS[store]),
    })) as { text?: string; data?: { text?: string } } | undefined
    const parsed = parseJsonObject(result?.data?.text ?? result?.text ?? "")
    if (!parsed || typeof parsed !== "object") return current
    const raw = (parsed as { entries?: unknown }).entries
    if (!Array.isArray(raw)) return current
    const normalized: string[] = []
    for (const item of raw) {
      if (typeof item !== "string") return current
      const cleaned = item.replace(/\s+/g, " ").trim()
      if (!cleaned) return current
      normalized.push(cleaned)
    }
    if (!normalized.length && (current.length > 0 || incoming.length > 0)) return current
    if (size(normalized) > LIMITS[store]) return current
    save(store, normalized, directory)
    return normalized
  } catch {
    return current
  }
}

function render(store: Store, directory?: string) {
  const list = entries(store, directory)
  return `${list.length ? list.map((entry) => `- ${entry}`).join("\n") : "(nothing yet)"}\n(${size(list)}/${LIMITS[store]} characters used)`
}

// What the model sees. Kept short and stable so it barely disturbs the prompt cache.
function block(directory?: string) {
  const user = entries("user")
  const notes = entries("notes")
  const project = directory ? entries("project", directory) : []
  const lines = [
    "# Memory",
    "You keep a small memory that carries over between conversations. Use the `memory` tool to change it:",
    "- `user`: lasting facts about the person: their name, role, preferences, how they like answers, what they are working toward.",
    "- `notes`: your own notes: their setup, tools, conventions, and corrections they have made to how you work.",
    "- `project`: lasting facts specific to this folder or repository: architecture, commands, conventions, key paths.",
    "Save something when you learn it and it will still matter next time; not task progress, not things already in their files. When a store is full, merge or drop entries before adding.",
    "What the person tells you about themselves and how they like things done is saved for you automatically after each message, and shows up here. Use `memory` yourself for what you find out while working (their setup, a convention, what fixed a problem) and to correct or remove an entry that is wrong. Don't save one-off instructions for this task only.",
    "Don't announce what was saved; the app shows the person each thing learned, under your reply, with a way to undo it. Never claim to remember something that isn't in this memory.",
  ]
  if (user.length) lines.push("", "## About the person", ...user.map((entry) => `- ${entry}`))
  if (notes.length) lines.push("", "## Your notes", ...notes.map((entry) => `- ${entry}`))
  if (project.length) lines.push("", "## About this folder", ...project.map((entry) => `- ${entry}`))
  return lines.join("\n")
}

const NUDGE_AFTER = 8

// Pictures made in a chat belong to the chat: in its folder they show up under Made and
// in the image studio, and they last (the tool's default is a temp folder). Caimex One
// shows each picture in the conversation by itself, so the reply needn't describe it.
const IMAGES = [
  "# Pictures",
  "When you make or change a picture with experimental_image_generate, pass `path` as images/<a-short-name>.png in the working folder, so it is kept with the chat. The picture appears in the conversation on its own: don't paste its path or describe it at length, say in a line what you made.",
].join("\n")

export const memoryTool = {
  description:
    "Change your lasting memory, which is shown to you at the start of every conversation. `add` a new entry, `replace` the entry containing `match` with `text`, or `remove` the entry containing `match`. Keep entries to one line each. Use `user` for facts about the person, `notes` for your own notes about their setup and preferences, `project` for facts specific to the current folder.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["add", "replace", "remove"] },
      store: { type: "string", enum: ["user", "notes", "project"] },
      text: { type: "string", description: "The entry to write (add, replace). One line." },
      match: { type: "string", description: "A piece of the existing entry to change (replace, remove)." },
    },
    required: ["action", "store"],
    additionalProperties: false,
  },
  execute: async (
    input: { action?: string; store?: string; text?: string; match?: string },
    context?: { directory?: string },
  ) => {
    if (!memoryOn()) throw new Error("Memory is switched off. Don't try again in this conversation.")
    const store: Store | undefined =
      input.store === "user"
        ? "user"
        : input.store === "notes"
          ? "notes"
          : input.store === "project"
            ? "project"
            : undefined
    if (!store) throw new Error('`store` must be "user", "notes", or "project".')
    const directory = context?.directory
    if (store === "project" && !directory) throw new Error("A folder is required for project memory.")
    const text = (input.text ?? "").replace(/\s+/g, " ").trim()
    const match = (input.match ?? "").trim().toLowerCase()
    const list = entries(store, directory)
    const found = match ? list.findIndex((entry) => entry.toLowerCase().includes(match)) : -1

    if (input.action === "remove" || input.action === "replace") {
      if (!match) throw new Error("Say which entry with `match`: a piece of its text.")
      if (found === -1)
        throw new Error(`No entry in ${store} contains "${input.match}".\nCurrent entries:\n${render(store, directory)}`)
    }
    if (input.action !== "remove" && !text) throw new Error("`text` is empty.")

    const next =
      input.action === "add"
        ? [...list, text]
        : input.action === "replace"
          ? list.map((entry, index) => (index === found ? text : entry))
          : input.action === "remove"
            ? list.filter((_, index) => index !== found)
            : undefined
    if (!next) throw new Error('`action` must be "add", "replace" or "remove".')
    if (input.action === "add" && list.some((entry) => entry.toLowerCase() === text.toLowerCase()))
      return `Already remembered.\n${render(store, directory)}`
    if (size(next) > LIMITS[store])
      throw new Error(
        `That would take ${store} over its ${LIMITS[store]}-character limit. Merge or remove entries first, then try again.\nCurrent entries:\n${render(store, directory)}`,
      )
    save(store, next, directory)
    return `Done. ${store} now holds:\n${render(store, directory)}`
  },
}

type ContextInput = {
  system: Array<{ type: "text"; text: string }>
  messages: Array<{ role: string; content: ReadonlyArray<{ type: string; name?: string }> }>
}

// Adds the memory to every request, and the learning nudge when a task has run long.
export async function registerMemory(ctx: Plugin.Context) {
  // An older service may not offer request hooks; memory then just isn't shown.
  const hook = (ctx.session as { hook?: (name: string, callback: (input: ContextInput) => void) => Promise<unknown> })
    .hook
  if (typeof hook !== "function") return
  await hook.call(ctx.session, "context", (input) => {
    if (memoryOn()) input.system.push({ type: "text", text: block(ctx.location.directory) })
    input.system.push({ type: "text", text: IMAGES })
    // Count tool calls since the person last spoke.
    const lastUser = input.messages.findLastIndex((message) => message.role === "user")
    const calls = input.messages
      .slice(lastUser + 1)
      .flatMap((message) => (message.role === "assistant" ? message.content : []))
      .filter((part) => part.type === "tool-call")
    if (calls.length < NUDGE_AFTER || calls.some((part) => part.name === "save_skill")) return
    input.system.push({
      type: "text",
      text: `This task has taken ${calls.length} steps so far. When you finish, if you worked out an approach that will come up again (a procedure, a format, a way around a problem), save it with save_skill so next time starts from it. Skip it if it was routine.`,
    })
  })
}
