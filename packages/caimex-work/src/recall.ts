import { Database } from "bun:sqlite"
import { existsSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// search_conversations: what was said in earlier conversations, for "what did we decide
// about X last week" or "find the chat where I pasted the budget". Reads the service's
// own database read-only and searches only what people and the model said (not tool
// output), so a hit is something worth quoting back.

type Spec = {
  description: string
  parameters: Record<string, unknown>
  execute: (input: any, context: { directory: string }) => Promise<string>
}

const DAY = 86_400_000

// The service keeps its database next to its other data; the newest one is in use.
function databasePath() {
  const data = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "caimex")
  if (!existsSync(data)) return undefined
  return readdirSync(data)
    .filter((name) => /^opencode.*\.db$/.test(name))
    .map((name) => ({ path: join(data, name), at: statSync(join(data, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .map((item) => item.path)
    .find((path) => {
      try {
        const db = new Database(path, { readonly: true })
        const ok = db.query("select 1 from sqlite_master where name = 'session_message'").get()
        db.close()
        return !!ok
      } catch {
        return false
      }
    })
}

type Row = { id: string; session_id: string; type: string; time_created: number; data: string; title: string | null; directory: string }

function said(row: Row) {
  try {
    const data = JSON.parse(row.data) as { text?: string; content?: { type: string; text?: string }[] }
    if (row.type === "user") return data.text ?? ""
    return (data.content ?? [])
      .filter((part) => part.type === "text" && part.text)
      .map((part) => part.text)
      .join("\n")
  } catch {
    return ""
  }
}

// A line or two around the first place every word appears.
function excerpt(text: string, words: string[]) {
  const lower = text.toLowerCase()
  const at = Math.max(0, Math.min(...words.map((word) => lower.indexOf(word)).filter((index) => index >= 0)))
  const start = Math.max(0, at - 160)
  const end = Math.min(text.length, at + 260)
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`
}

const when = (time: number) => new Date(time).toISOString().slice(0, 16).replace("T", " ")

export const searchConversations: Spec = {
  description:
    "Search what was said in this person's earlier conversations with you: their messages and your replies (not tool output). Use it when they refer to something from before (\"what did we decide about the launch\", \"the chat where I sent the budget\") or when earlier context would help. Every word in `query` must appear in a message. Returns matching messages with the conversation title, date and a short excerpt; use `conversation` to read more of one conversation.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Words to look for. All must appear (case doesn't matter)." },
      days: { type: "number", description: "Only look this many days back. Default: all time." },
      here_only: { type: "boolean", description: "Only conversations in the current folder." },
      who: { type: "string", enum: ["anyone", "person", "assistant"], description: "Whose messages to search. Default anyone." },
      conversation: {
        type: "string",
        description: "A conversation id from an earlier result: returns its messages in order (with query, only those that match).",
      },
      limit: { type: "number", description: "How many results, at most 40. Default 12." },
    },
  },
  async execute(input, context) {
    const path = databasePath()
    if (!path) return "There is no conversation history on this computer yet."
    const words = String(input.query ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 8)
    const conversation = typeof input.conversation === "string" ? input.conversation : undefined
    if (!words.length && !conversation) return "Give a query, or a conversation id to read."
    const limit = Math.min(40, Math.max(1, Number(input.limit) || 12))
    const types = input.who === "person" ? ["user"] : input.who === "assistant" ? ["assistant"] : ["user", "assistant"]
    const where = [`m.type in (${types.map(() => "?").join(",")})`]
    const values: (string | number)[] = [...types]
    for (const word of words) {
      where.push("instr(lower(m.data), ?) > 0")
      values.push(word)
    }
    if (conversation) {
      where.push("m.session_id = ?")
      values.push(conversation)
    }
    if (Number(input.days) > 0) {
      where.push("m.time_created >= ?")
      values.push(Date.now() - Number(input.days) * DAY)
    }
    if (input.here_only) {
      where.push("s.directory = ?")
      values.push(context.directory)
    }
    const db = new Database(path, { readonly: true })
    try {
      // The raw JSON also holds tool calls; overfetch, then keep messages whose spoken
      // text really has every word.
      const rows = db
        .query(
          `select m.id, m.session_id, m.type, m.time_created, m.data, s.title, s.directory
           from session_message m join session_v2 s on s.id = m.session_id
           where ${where.join(" and ")}
           order by m.time_created ${conversation ? "asc" : "desc"} limit ?`,
        )
        .all(...values, conversation ? 400 : limit * 6) as Row[]
      const hits = rows
        .map((row) => ({ row, text: said(row) }))
        .filter(({ text }) => text && words.every((word) => text.toLowerCase().includes(word)))
        .slice(0, conversation ? 60 : limit)
      // Untitled conversations go by their first message, as the app shows them.
      const titles = new Map<string, string>()
      const titleOf = (row: Row) => {
        if (row.title) return row.title
        if (!titles.has(row.session_id)) {
          const first = db
            .query("select data from session_message where session_id = ? and type = 'user' order by seq limit 1")
            .get(row.session_id) as { data: string } | null
          const text = first ? said({ ...row, type: "user", data: first.data }).replace(/\s+/g, " ").trim() : ""
          titles.set(row.session_id, text ? (text.length > 60 ? `${text.slice(0, 60)}…` : text) : "Untitled")
        }
        return titles.get(row.session_id)!
      }
      if (!hits.length)
        return conversation
          ? "Nothing in that conversation matches."
          : `No earlier messages contain ${words.map((word) => `"${word}"`).join(" and ")}. Try fewer or different words.`
      if (conversation) {
        const title = titleOf(hits[0].row)
        return [
          `${title} (${conversation})`,
          ...hits.map(
            ({ row, text }) =>
              `\n[${when(row.time_created)}] ${row.type === "user" ? "Person" : "You"}:\n${text.length > 1500 ? `${text.slice(0, 1500)}…` : text}`,
          ),
        ].join("\n")
      }
      return hits
        .map(
          ({ row, text }) =>
            `- ${titleOf(row)} · ${when(row.time_created)} · ${row.type === "user" ? "person" : "you"} · conversation ${row.session_id}${row.directory === context.directory ? " · this folder" : ""}\n  ${words.length ? excerpt(text, words) : text.slice(0, 300)}`,
        )
        .join("\n")
    } finally {
      db.close()
    }
  },
}
