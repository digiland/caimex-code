// A goal is a standing objective for a thread. While one is armed, the app starts the
// next round itself each time a run ends, until the work says it is done or stuck, the
// person pauses it, or it runs out of rounds. The service knows nothing about goals:
// the loop lives here, so it only turns while the app is open.
export type Goal = {
  objective: string
  state: "active" | "paused" | "done" | "blocked"
  // Rounds the app has started on its own, not counting the first.
  rounds: number
  // Why it is paused or blocked, in the agent's words or the app's.
  note?: string
}

// Enough for real work, small enough that a goal that can never finish stops on its own.
export const GOAL_ROUNDS = 25

const ENDINGS =
  "When the goal is fully achieved and you have checked it, end your reply with a line that says exactly: GOAL COMPLETE. " +
  "If you cannot get further without me, end with a line starting: GOAL BLOCKED: followed by what you need."

export const goalPrompt = (objective: string) =>
  `Goal: ${objective}\n\nKeep working on this until it is done; don't stop to ask whether to continue. ${ENDINGS}`

const CONTINUE = "Continue toward the goal"
export const continuePrompt = (objective: string, round: number) =>
  `${CONTINUE} (round ${round}): ${objective}\n\nPick up where you left off and do the next piece of work. ${ENDINGS}`

// The app's own nudges are shown as a quiet marker in the transcript, not as something
// the person said.
export function continuationRound(text: string) {
  if (!text.startsWith(CONTINUE)) return undefined
  return Number(/\(round (\d+)\)/.exec(text)?.[1] ?? 0)
}
export const isGoalPrompt = (text: string) => text.startsWith("Goal: ") && text.includes("GOAL COMPLETE")
export const goalObjective = (text: string) => text.slice("Goal: ".length).split("\n")[0]

const MARKER = /^[ \t>*_`-]*GOAL (COMPLETE|BLOCKED)\b[:\s]*(.*?)[ \t*_`.]*$/m

// What the reply says about the goal, if anything.
export function verdict(text: string): Pick<Goal, "state" | "note"> | undefined {
  const match = MARKER.exec(text)
  if (!match) return undefined
  return match[1] === "COMPLETE" ? { state: "done" } : { state: "blocked", note: match[2].trim() || undefined }
}

// The markers are for the app; the person reads the bar above the composer instead.
export const withoutMarkers = (text: string) => text.replace(new RegExp(MARKER.source, "gm"), "").trimEnd()

export type GoalCommand = { verb: "set"; objective: string } | { verb: "pause" | "resume" | "clear" | "status" }

// "/goal ship the importer", "/goal pause", "/goal resume", "/goal clear", "/goal".
export function parseGoalCommand(text: string): GoalCommand | undefined {
  const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return undefined
  const rest = (match[1] ?? "").trim()
  if (!rest) return { verb: "status" }
  if (rest === "pause" || rest === "resume" || rest === "clear") return { verb: rest }
  return { verb: "set", objective: rest.replace(/^edit\s+/, "") }
}
