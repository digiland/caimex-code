import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ipcMain } from "electron"

// Settings → Tools. The work plugin lists every tool the service offers in
// tools-catalog.json and takes the ones named in tools-off.json out of what the model
// sees (caimex-work/src/switches.ts); this side reads the one and writes the other.

export type ToolEntry = { id: string; about: string; on: boolean }

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
const offFile = () => join(configDir(), "tools-off.json")
const catalogFile = () => join(configDir(), "tools-catalog.json")

function read<T>(path: string, fallback: T): T {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback
  } catch {
    return fallback
  }
}

function off() {
  const value = read<unknown>(offFile(), [])
  return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [])
}

export function registerTools() {
  ipcMain.handle("tools:get", (): ToolEntry[] => {
    const switched = off()
    const catalog = read<{ id: string; about: string }[]>(catalogFile(), [])
    // A tool switched off is gone from the service's list, but still belongs here.
    const known = new Set(catalog.map((tool) => tool.id))
    return [
      ...catalog.map((tool) => ({ ...tool, on: !switched.has(tool.id) })),
      ...[...switched].filter((id) => !known.has(id)).map((id) => ({ id, about: "", on: false })),
    ].sort((a, b) => a.id.localeCompare(b.id))
  })
  ipcMain.handle("tools:set", (_event, id: unknown, on: unknown) => {
    if (typeof id !== "string" || !/^[\w.-]{1,128}$/.test(id)) throw new Error("Bad tool name")
    const switched = off()
    if (on) switched.delete(id)
    else switched.add(id)
    mkdirSync(configDir(), { recursive: true })
    writeFileSync(offFile(), `${JSON.stringify([...switched].sort(), null, 1)}\n`)
  })
}
