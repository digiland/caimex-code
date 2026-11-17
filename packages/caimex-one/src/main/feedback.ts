import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { app, ipcMain } from "electron"

// 👍 / 👎 on replies, kept on this Mac (feedback.json in the app's data folder). A rating
// remembers which model wrote the reply and the start of it, so the list in Settings
// still makes sense after the conversation is gone, and it can be saved as a file.

export type Rating = {
  messageID: string
  sessionID: string
  rating: "up" | "down"
  note?: string
  model?: string
  excerpt?: string
  at: number
}

const file = () => join(app.getPath("userData"), "feedback.json")

function load(): Rating[] {
  try {
    return existsSync(file()) ? (JSON.parse(readFileSync(file(), "utf8")) as Rating[]) : []
  } catch {
    return []
  }
}

const save = (all: Rating[]) => writeFileSync(file(), `${JSON.stringify(all, null, 1)}\n`)
const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : undefined)

export function registerFeedback() {
  ipcMain.handle("feedback:session", (_event, sessionID: unknown) =>
    load().filter((item) => item.sessionID === sessionID),
  )
  ipcMain.handle("feedback:all", () => load().sort((a, b) => b.at - a.at))
  ipcMain.handle("feedback:set", (_event, input: Partial<Rating> & { rating: Rating["rating"] | null }) => {
    if (typeof input?.messageID !== "string" || typeof input.sessionID !== "string") throw new Error("Bad rating")
    const rest = load().filter((item) => item.messageID !== input.messageID)
    if (input.rating !== "up" && input.rating !== "down") {
      save(rest)
      return null
    }
    const rating: Rating = {
      messageID: input.messageID,
      sessionID: input.sessionID,
      rating: input.rating,
      note: text(input.note, 2000) || undefined,
      model: text(input.model, 200),
      excerpt: text(input.excerpt, 300),
      at: Date.now(),
    }
    save([...rest, rating])
    return rating
  })
  ipcMain.handle("feedback:forget", (_event, messageID: unknown) =>
    save(messageID === "all" ? [] : load().filter((item) => item.messageID !== messageID)),
  )
}
