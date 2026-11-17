import { createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"

// Loop guard. A model that is stuck tends to repeat a call it already made and get the
// same answer back. When the same call (tool, input and result all identical) shows up
// for the 3rd, 5th and 8th time among a session's recent calls, a short note is added to
// the result so the model looks at what it already has and changes approach or finishes.
// It never blocks a call. Comparing the result too keeps legitimate repeats quiet:
// polling a job that is moving, or reading a file again after editing it.

const WINDOW = 16
const REMIND_AT = new Set([3, 5, 8])

type Content = string | ReadonlyArray<{ type: string; text?: string } & Record<string, unknown>>

const fingerprint = (tool: string, input: unknown, content: unknown, output: unknown) =>
  createHash("sha256")
    .update(JSON.stringify([tool, input ?? null, content ?? null, output ?? null]))
    .digest("hex")

export function reminder(tool: string, times: number) {
  const base = `You have now made this exact ${tool} call ${times} times and got the same result each time.`
  if (times >= 8)
    return `${base} Repeating it will not change anything. Stop calling it: answer with what you have, or tell the person what is blocking you.`
  if (times >= 5)
    return `${base} Use the result you already have. Try a different tool or different input, or finish.`
  return `${base} Read the result above before calling it again; if it is not what you need, change the approach.`
}

/** Counts a finished call; returns how many times this same call has been seen recently. */
export function createCounter() {
  const recent = new Map<string, string[]>()
  return (session: string, key: string) => {
    const list = recent.get(session) ?? []
    list.push(key)
    if (list.length > WINDOW) list.shift()
    recent.set(session, list)
    return list.filter((item) => item === key).length
  }
}

export async function registerGuard(ctx: Plugin.Context) {
  const count = createCounter()
  await ctx.tool.hook("execute.after", (event) => {
    if (event.status !== "completed") return
    const content = event.result.content as Content | undefined
    // Without content there is nothing safe to add a note to.
    if (content === undefined) return
    const times = count(String(event.sessionID), fingerprint(event.tool, event.input, content, event.result.output))
    if (!REMIND_AT.has(times)) return
    const note = { type: "text", text: reminder(event.tool, times) }
    event.result = {
      ...event.result,
      content: (typeof content === "string" ? [{ type: "text", text: content }, note] : [...content, note]) as never,
    }
  })
}
