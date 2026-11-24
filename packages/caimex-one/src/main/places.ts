import { execFile } from "node:child_process"
import { existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { promisify } from "node:util"
import { ipcMain } from "electron"

const exec = promisify(execFile)

export type GitInfo = {
  isGit: boolean
  branch?: string
  changed: number
  staged: number
  untracked: number
}

async function gitInfo(directory: string): Promise<GitInfo> {
  if (!isAbsolute(directory) || !existsSync(directory)) return { isGit: false, changed: 0, staged: 0, untracked: 0 }
  try {
    const { stdout } = await exec("git", ["status", "--porcelain=v1", "-b"], {
      cwd: directory,
      timeout: 2000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    })
    const lines = stdout.split(/\r?\n/).filter(Boolean)
    const head = lines[0]?.startsWith("## ") ? lines[0].slice(3) : ""
    const branch = head.split("...")[0].replace(/^No commits yet on /, "").trim() || undefined
    let changed = 0
    let staged = 0
    let untracked = 0
    for (const line of lines.slice(1)) {
      if (line.startsWith("??")) {
        untracked += 1
        changed += 1
        continue
      }
      const x = line[0]
      const y = line[1]
      if (x && x !== " ") staged += 1
      if ((x && x !== " ") || (y && y !== " ")) changed += 1
    }
    return { isGit: true, branch, changed, staged, untracked }
  } catch {
    return { isGit: false, changed: 0, staged: 0, untracked: 0 }
  }
}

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
  ipcMain.handle("places:gitInfo", (_event, directory: unknown) =>
    typeof directory === "string" ? gitInfo(directory) : { isGit: false, changed: 0, staged: 0, untracked: 0 },
  )
}
