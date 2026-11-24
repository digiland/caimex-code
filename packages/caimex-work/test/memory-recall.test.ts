import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { factsFrom, factsPrompt, persistLearnedFacts } from "../src/learn"
import {
  addEntries,
  consolidateEntries,
  consolidatePrompt,
  entries,
  LIMITS,
  memoryDir,
  memoryTool,
  projectMemoryFile,
  registerMemory,
  save,
} from "../src/memory"
import { searchConversations } from "../src/recall"
import { learnedSkillsDir } from "../src/tools"

let root = ""
const savedEnv = {
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  CAIMEX_WORK_ROOT: process.env.CAIMEX_WORK_ROOT,
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "caimex-work-test-"))
  process.env.XDG_CONFIG_HOME = join(root, "config")
  process.env.XDG_DATA_HOME = join(root, "data")
  process.env.CAIMEX_WORK_ROOT = join(root, "work")
})

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(root, { recursive: true, force: true })
})

describe("project-scoped memory", () => {
  test("hashes canonical directory outside git repo and normalizes trailing slashes", () => {
    const a = projectMemoryFile("/Users/dev/project-alpha")
    const b = projectMemoryFile("/Users/dev/project-alpha///")
    const c = projectMemoryFile("/Users/dev/project-beta")
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a.startsWith(join(memoryDir(), "projects"))).toBe(true)
    expect(a).toMatch(/\/[0-9a-f]{16}\.md$/)
  })

  test("saves, reads, and exposes project memory via tool and context hook", async () => {
    const dir = join(root, "my-repo")
    save("project", ["Run tests with bun test inside packages/core."], dir)
    expect(entries("project", `${dir}/`)).toEqual(["Run tests with bun test inside packages/core."])

    const toolResult = await memoryTool.execute(
      { action: "add", store: "project", text: "Default branch is dev." },
      { directory: dir },
    )
    expect(toolResult).toContain("Default branch is dev.")
    expect(entries("project", dir)).toEqual([
      "Run tests with bun test inside packages/core.",
      "Default branch is dev.",
    ])

    let contextHook: ((input: { system: Array<{ type: "text"; text: string }>; messages: unknown[] }) => void) | undefined
    const ctx = {
      location: { directory: dir },
      session: {
        hook: async (name: string, fn: typeof contextHook) => {
          if (name === "context") contextHook = fn
        },
      },
    } as unknown as Plugin.Context

    await registerMemory(ctx)
    const input = { system: [] as Array<{ type: "text"; text: string }>, messages: [] }
    contextHook?.(input)
    const memoryText = input.system.map((part) => part.text).join("\n")
    expect(memoryText).toContain("## About this folder")
    expect(memoryText).toContain("Default branch is dev.")
  })
})

describe("smart consolidation on cap", () => {
  test("consolidates and persists entries within store limit", async () => {
    const current = ["Uses TypeScript strict mode.", "Prefers concise tables."]
    const incoming = ["Always format dates as YYYY-MM-DD."]
    const prompt = consolidatePrompt("user", current, incoming, LIMITS.user)
    expect(prompt).toContain("1500")
    expect(prompt).toContain("Uses TypeScript strict mode.")
    expect(prompt).toContain("Always format dates as YYYY-MM-DD.")

    const merged = await consolidateEntries(
      "user",
      current,
      incoming,
      async () => ({ text: JSON.stringify({ entries: ["Uses TypeScript strict mode.", "Prefers concise tables and YYYY-MM-DD dates."] }) }),
    )
    expect(merged).toEqual(["Uses TypeScript strict mode.", "Prefers concise tables and YYYY-MM-DD dates."])
    expect(entries("user")).toEqual(merged)
  })

  test("keeps current entries without data loss on invalid output, overflow, or error", async () => {
    const current = ["Keep this existing fact."]
    save("user", current)

    const badJson = await consolidateEntries("user", current, ["New fact"], async () => ({ text: "not json" }))
    expect(badJson).toEqual(current)
    expect(entries("user")).toEqual(current)

    const overLimit = await consolidateEntries("user", current, ["New fact"], async () => ({
      text: JSON.stringify({ entries: ["x".repeat(LIMITS.user + 10)] }),
    }))
    expect(overLimit).toEqual(current)
    expect(entries("user")).toEqual(current)

    const emptyItem = await consolidateEntries("user", current, ["New fact"], async () => ({
      text: JSON.stringify({ entries: ["Valid", "   "] }),
    }))
    expect(emptyItem).toEqual(current)

    const thrown = await consolidateEntries("user", current, ["New fact"], async () => {
      throw new Error("model offline")
    })
    expect(thrown).toEqual(current)
    expect(entries("user")).toEqual(current)
  })

  test("persistLearnedFacts extracts project facts and consolidates when store hits cap", async () => {
    const dir = join(root, "repo-cap")
    const parsed = factsFrom({
      user: [],
      notes: [],
      project: ["Uses bun test per package."],
    })
    expect(parsed.project).toEqual([{ text: "Uses bun test per package." }])
    expect(factsPrompt({ message: "hi", user: [], notes: [], project: ["Existing"], directory: dir })).toContain("project")

    // Fill project store near the 2500-char limit so a new fact overflows addEntries.
    const filler = Array.from({ length: 12 }, (_, i) => `Fact ${i}: ${"a".repeat(195)}`)
    save("project", filler, dir)

    const incoming = [{ text: "Build with bun run build inside packages/caimex-work." }]
    const saved = await persistLearnedFacts(
      { user: [], notes: [], project: incoming },
      async () => ({
        text: JSON.stringify({
          entries: ["Consolidated project facts.", "Build with bun run build inside packages/caimex-work."],
        }),
      }),
      dir,
    )

    expect(saved).toEqual([
      { kind: "memory", store: "project", text: "Consolidated project facts.", directory: dir },
      {
        kind: "memory",
        store: "project",
        text: "Build with bun run build inside packages/caimex-work.",
        directory: dir,
      },
    ])
    expect(entries("project", dir)).toEqual([
      "Consolidated project facts.",
      "Build with bun run build inside packages/caimex-work.",
    ])
  })
})

describe("unified recall", () => {
  test("returns memory and learned skills even when no SQLite DB exists", async () => {
    const dir = join(root, "recall-repo")
    save("user", ["Works on Caimex quarterly forecasts."])
    save("project", ["Forecast scripts live in analysis/forecast.py."], dir)
    mkdirSync(learnedSkillsDir(), { recursive: true })
    writeFileSync(
      join(learnedSkillsDir(), "forecast-check.md"),
      "---\nname: forecast-check\ndescription: Verify forecast totals against ledger\n---\n\nAlways reconcile quarterly totals.\n",
    )

    const hit = await searchConversations.execute({ query: "forecast" }, { directory: dir })
    expect(hit).toContain("## Memory & Learned Skills")
    expect(hit).toContain("[memory: user] Works on Caimex quarterly forecasts.")
    expect(hit).toContain("[memory: project] Forecast scripts live in analysis/forecast.py.")
    expect(hit).toContain("[skill: forecast-check] forecast-check — Verify forecast totals against ledger")

    const excluded = await searchConversations.execute({ query: "forecast", include_memory: false }, { directory: dir })
    expect(excluded).toBe("There is no conversation history on this computer yet.")
  })

  test("places Memory & Learned Skills ahead of Earlier Conversations when SQLite also matches", async () => {
    const dir = join(root, "recall-db-repo")
    save("notes", ["Always include launch checklist table."])

    const dataDir = join(process.env.XDG_DATA_HOME!, "caimex")
    mkdirSync(dataDir, { recursive: true })
    const db = new Database(join(dataDir, "opencode.db"))
    try {
      db.run("create table session_v2 (id text primary key, title text, directory text)")
      db.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, data text)")
      db.run("insert into session_v2 values ('sess-1', 'Q3 Launch', ?)", [dir])
      db.run("insert into session_message values ('msg-1', 'sess-1', 'user', 1, ?, ?)", [
        Date.now(),
        JSON.stringify({ text: "We decided the launch date is Friday." }),
      ])
    } finally {
      db.close()
    }

    const both = await searchConversations.execute({ query: "launch" }, { directory: dir })
    expect(both.indexOf("## Memory & Learned Skills")).toBe(0)
    expect(both.indexOf("## Earlier Conversations")).toBeGreaterThan(both.indexOf("## Memory & Learned Skills"))
    expect(both).toContain("[memory: notes] Always include launch checklist table.")
    expect(both).toContain("Q3 Launch")

    // Memory-only hit when SQLite has no matching messages.
    const memoryOnly = await searchConversations.execute({ query: "checklist" }, { directory: dir })
    expect(memoryOnly).toContain("## Memory & Learned Skills")
    expect(memoryOnly).not.toContain("No earlier messages")

    // Conversation read mode skips memory section.
    const convo = await searchConversations.execute({ conversation: "sess-1" }, { directory: dir })
    expect(convo).toContain("Q3 Launch (sess-1)")
    expect(convo).not.toContain("## Memory & Learned Skills")
  })
})
