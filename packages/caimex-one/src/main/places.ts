import { existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ipcMain } from "electron"

// Every thread is a daemon session, and a session needs a folder. A thread that was
// given none lives in one shared scratch folder; a work task gets its own folder under
// the same root Caimex Code uses, so a task started in either app shows up in both.
export const chatRoot = () => process.env.CAIMEX_CHAT_ROOT || join(homedir(), "Caimex", "Chat")
export const workRoot = () => process.env.CAIMEX_WORK_ROOT || join(homedir(), "Caimex Work")

const slug = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 48)
    .replace(/-+$/, "") || "task"

// A new folder for a task; a name already taken gets a numeric suffix.
function newTask(name: string) {
  const root = workRoot()
  mkdirSync(root, { recursive: true })
  const base = slug(name)
  let folder = join(root, base)
  for (let n = 2; existsSync(folder); n++) folder = join(root, `${base}-${n}`)
  mkdirSync(folder)
  return folder
}

export function registerPlaces() {
  ipcMain.handle("places:info", () => {
    mkdirSync(chatRoot(), { recursive: true })
    mkdirSync(workRoot(), { recursive: true })
    return { chat: chatRoot(), work: workRoot(), home: homedir() }
  })
  ipcMain.handle("places:newTask", (_event, name: unknown) => newTask(typeof name === "string" ? name : "task"))
}
