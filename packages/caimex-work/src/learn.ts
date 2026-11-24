import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { addEntries, consolidateEntries, entries, memoryDir, memoryOn, type Generate, type Store } from "./memory"
import { learnedSkillsDir } from "./tools"

// Learning that doesn't depend on the model remembering to do it. Smaller models
// rarely call `memory` on their own, so after each thing the person says, a short side
// request reads it for anything lasting (a fact about them, a preference, a correction,
// or a project convention) and saves it. After a long task, another asks whether a
// reusable method came out of it and writes it down as a skill. Each thing learned goes
// in a journal (memory/learned.jsonl) under the message it came from, which is how
// Caimex One shows it under the reply with a way to take it back.

export type Learning =
  | { kind: "memory"; store: "user" | "notes"; text: string }
  | { kind: "memory"; store: "project"; text: string; directory: string }
  | { kind: "skill"; name: string; description: string; path: string }

export const journalFile = () => join(memoryDir(), "learned.jsonl")

function journal(sessionID: string, messageID: string, items: Learning[]) {
  if (!items.length) return
  mkdirSync(memoryDir(), { recursive: true })
  appendFileSync(
    journalFile(),
    items.map((item) => JSON.stringify({ sessionID, messageID, time: Date.now(), ...item })).join("\n") + "\n",
  )
}

async function ask(generate: Generate, prompt: string) {
  const result = (await generate({ prompt })) as { text?: string; data?: { text?: string } } | undefined
  const text = result?.data?.text ?? result?.text ?? ""
  // The answer is meant to be bare JSON; take the outermost object if it came wrapped.
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start === -1 || end <= start) return undefined
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown
  } catch {
    return undefined
  }
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text)
const line = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "")

// What one message teaches, as lines for each store.
export function factsPrompt(input: {
  message: string
  previous?: string
  user: string[]
  notes: string[]
  project?: string[]
  directory?: string
}) {
  const project = input.project ?? []
  return [
    "You keep a small memory about a person for their AI assistant. It is shown to the assistant in every future conversation.",
    "",
    "Already remembered about them:",
    ...(input.user.length ? input.user.map((entry) => `- ${entry}`) : ["(nothing)"]),
    "Already remembered about how they like things done:",
    ...(input.notes.length ? input.notes.map((entry) => `- ${entry}`) : ["(nothing)"]),
    `Already remembered about this folder (${input.directory ?? "current folder"}):`,
    ...(project.length ? project.map((entry) => `- ${entry}`) : ["(nothing)"]),
    "",
    ...(input.previous ? ["The assistant's previous reply, for context:", `"""${clip(input.previous, 1500)}"""`, ""] : []),
    "The person's new message:",
    `"""${clip(input.message, 3000)}"""`,
    "",
    "What in the new message is worth remembering for future conversations?",
    '- "user": lasting facts about the person: their name, role, organisation, where they are, what they work on, their goals.',
    '- "notes": lasting preferences and corrections about how they want things done: format, tone, length, language, tools, sources. A complaint about the previous reply counts when it says what they want instead.',
    '- "project": lasting facts specific to this folder or repository: architecture, build/test commands, conventions, key file locations.',
    "Only what they say or clearly mean about themselves, how they always want things, or this folder. Not what they ask for in this task only, not questions, not anything already remembered. Write each as one short plain line, e.g. \"Name is Brendon.\", \"Wants option lists as tables, not bullet points.\", or \"Run tests with bun test inside packages/core.\"",
    'If something new changes an entry already remembered, give it as {"text": "<new line>", "replaces": "<the old entry>"}.',
    'Answer with JSON only: {"user": [...], "notes": [...], "project": [...]}. Most messages have nothing to remember; then answer {"user": [], "notes": [], "project": []}.',
  ].join("\n")
}

export type Fact = { text: string; replaces?: string }

export function factsFrom(answer: unknown): Record<Store, Fact[]> {
  const read = (value: unknown): Fact[] =>
    (Array.isArray(value) ? value : [])
      .map((item): Fact | undefined => {
        if (typeof item === "string") return line(item) ? { text: line(item) } : undefined
        if (!item || typeof item !== "object") return undefined
        const text = line((item as { text?: unknown }).text)
        const replaces = line((item as { replaces?: unknown }).replaces)
        return text ? { text, replaces: replaces || undefined } : undefined
      })
      .filter((fact): fact is Fact => !!fact && fact.text.length <= 300)
      .slice(0, 5)
  const object = (answer ?? {}) as Record<string, unknown>
  return { user: read(object.user), notes: read(object.notes), project: read(object.project) }
}

export async function persistLearnedFacts(
  facts: Record<Store, Fact[]>,
  generate: Generate,
  directory?: string,
): Promise<Learning[]> {
  const saved: Learning[] = []
  for (const store of ["user", "notes", "project"] as const) {
    const storeDir = store === "project" ? directory : undefined
    const storeFacts = facts[store]
    if (!storeFacts.length || (store === "project" && !storeDir)) continue

    const before = entries(store, storeDir)
    const added = addEntries(store, storeFacts, storeDir)
    const after = entries(store, storeDir)
    const overflow = storeFacts
      .map((fact) => fact.text)
      .filter((text) => !after.some((entry) => entry.toLowerCase() === text.toLowerCase()))

    if (!overflow.length) {
      for (const text of added) {
        saved.push(store === "project" ? { kind: "memory", store, text, directory: storeDir! } : { kind: "memory", store, text })
      }
      continue
    }

    const merged = await consolidateEntries(store, after, overflow, generate, storeDir)
    const beforeLower = new Set(before.map((entry) => entry.toLowerCase()))
    for (const text of merged) {
      if (beforeLower.has(text.toLowerCase())) continue
      saved.push(store === "project" ? { kind: "memory", store, text, directory: storeDir! } : { kind: "memory", store, text })
    }
  }
  return saved
}

// A method worth keeping from a task that took many steps, or nothing.
export function methodPrompt(input: { request: string; steps: string[]; answer: string; skills: string[] }) {
  return [
    "An AI assistant just finished a task that took many steps. Decide whether it worked out a way of doing something that will come up again, worth writing down so next time starts from it: a procedure, a format that worked, how to get around a problem.",
    "Routine work, one-off answers and findings are not methods. Most tasks have none.",
    "",
    "Skills it already has:",
    ...(input.skills.length ? input.skills.map((skill) => `- ${skill}`) : ["(none)"]),
    "",
    "What the person asked:",
    `"""${clip(input.request, 2000)}"""`,
    "",
    "What it did, in order:",
    ...input.steps.slice(0, 40).map((step) => `- ${clip(step, 200)}`),
    "",
    "How it answered:",
    `"""${clip(input.answer, 2000)}"""`,
    "",
    'If there is a method, answer with JSON only: {"name": "kebab-case-name", "description": "one line saying when to use it", "body": "the steps in Markdown, written as instructions for next time"}. If not, answer {"name": null}.',
  ].join("\n")
}

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// What a turn looked like, from the requests the model was sent.
type Turn = { request: string; steps: string[]; answer: string; skillSaved: boolean; memorySaved: boolean }
type Content = ReadonlyArray<{ type: string; text?: string; name?: string; input?: unknown }>
type Messages = ReadonlyArray<{ role: string; content: string | Content }>

const textOf = (content: string | Content) =>
  typeof content === "string"
    ? content
    : content
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("\n")

export function turnOf(messages: Messages): Turn & { previous: string } {
  const last = messages.findLastIndex((message) => message.role === "user")
  const before = messages.slice(0, Math.max(last, 0)).findLast((message) => message.role === "assistant")
  const after = messages.slice(last + 1)
  const calls = after
    .filter((message) => message.role === "assistant" && typeof message.content !== "string")
    .flatMap((message) => (message.content as Content).filter((part) => part.type === "tool-call"))
  return {
    request: last === -1 ? "" : textOf(messages[last].content),
    previous: before ? textOf(before.content) : "",
    steps: calls.map((part) => `${part.name}: ${clip(JSON.stringify(part.input ?? {}), 160)}`),
    answer: after
      .filter((message) => message.role === "assistant")
      .map((message) => textOf(message.content))
      .join("\n")
      .trim(),
    skillSaved: calls.some((part) => part.name === "save_skill" || !!part.name?.endsWith("_save_skill")),
    memorySaved: calls.some((part) => part.name === "memory" || !!part.name?.endsWith("_memory")),
  }
}

const METHOD_AFTER = 6

export async function registerLearning(ctx: Plugin.Context) {
  const hook = (
    ctx.session as unknown as { hook?: (name: string, callback: (input: never) => unknown) => Promise<unknown> }
  ).hook
  const generate = (ctx.experimental?.generate?.text ?? ctx.generate?.text) as Generate | undefined
  if (typeof hook !== "function" || typeof generate !== "function") return

  // The latest request per session, so the learners see the conversation around them.
  const turns = new Map<string, Turn & { previous: string }>()
  // The person's latest message per session, which learned things are filed under.
  const asked = new Map<string, string>()
  // Facts being read from what the person said, until the reply is done.
  const pending = new Map<string, Array<{ messageID: string; facts: Promise<Record<Store, Fact[]> | undefined> }>>()
  // Sessions a subagent works in: what's said there comes from the agent, not the person.
  const subagent = new Map<string, boolean>()
  const isSubagent = async (sessionID: string) => {
    if (!subagent.has(sessionID)) {
      const session = (await ctx.session.get({ sessionID } as never).catch(() => undefined)) as
        | { parentID?: string; data?: { parentID?: string } }
        | undefined
      subagent.set(sessionID, !!(session?.parentID ?? session?.data?.parentID))
    }
    return subagent.get(sessionID)!
  }

  await hook.call(ctx.session, "context", (input: { sessionID: string; messages: Messages }) => {
    turns.set(input.sessionID, turnOf(input.messages))
  })

  await hook.call(
    ctx.session,
    "prompt",
    (input: { sessionID: string; messageID: string; prompt: { text?: string }; metadata?: Record<string, unknown> }) => {
      const message = (input.prompt?.text ?? "").trim()
      asked.set(input.sessionID, input.messageID)
      if (!message || !memoryOn() || message.startsWith("/")) return
      const previous = turns.get(input.sessionID)?.answer
      // Off the request's path: the reply doesn't wait for it. What it finds is kept until
      // the reply is done, so a model that saved the same thing itself isn't doubled.
      const facts = (async () => {
        if (await isSubagent(input.sessionID)) return undefined
        const directory = ctx.location.directory
        return factsFrom(
          await ask(
            generate,
            factsPrompt({
              message,
              previous,
              user: entries("user"),
              notes: entries("notes"),
              project: entries("project", directory),
              directory,
            }),
          ),
        )
      })().catch(() => undefined)
      pending.set(input.sessionID, [...(pending.get(input.sessionID) ?? []), { messageID: input.messageID, facts }])
    },
  )

  await hook.call(ctx.session, "experimental.idle", (input: { sessionID: string }) => {
    const turn = turns.get(input.sessionID)
    const messageID = asked.get(input.sessionID)
    const found = pending.get(input.sessionID) ?? []
    pending.delete(input.sessionID)
    void (async () => {
      for (const item of found) {
        const facts = await item.facts
        // The model saved what it learned itself this turn: that stands instead.
        if (!facts || turn?.memorySaved || !memoryOn()) continue
        const saved = await persistLearnedFacts(facts, generate, ctx.location.directory)
        journal(input.sessionID, item.messageID, saved)
      }
    })().catch(() => {})
    if (!turn || !messageID || turn.skillSaved || turn.steps.length < METHOD_AFTER) return
    turns.delete(input.sessionID)
    void (async () => {
      if (await isSubagent(input.sessionID)) return
      const directory = learnedSkillsDir()
      const skills = existsSync(directory)
        ? readdirSync(directory).filter((file) => file.endsWith(".md")).map((file) => file.slice(0, -3))
        : []
      const method = (await ask(generate, methodPrompt({ ...turn, skills }))) as
        | { name?: unknown; description?: unknown; body?: unknown }
        | undefined
      const name = typeof method?.name === "string" ? method.name.trim() : ""
      const description = line(method?.description)
      const body = typeof method?.body === "string" ? method.body.trim() : ""
      if (!SKILL_NAME.test(name) || !description || !body || skills.includes(name)) return
      mkdirSync(directory, { recursive: true })
      const path = join(directory, `${name}.md`)
      writeFileSync(path, `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`)
      await ctx.skill.reload().catch(() => {})
      journal(input.sessionID, messageID, [{ kind: "skill", name, description, path }])
    })().catch(() => {})
  })
}
