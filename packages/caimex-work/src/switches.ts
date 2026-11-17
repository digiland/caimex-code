import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"

// Tool switches, for Settings → Tools in Caimex One. Every tool the service offers is
// written to tools-catalog.json with a one-line description; tools named in
// tools-off.json are taken out of the list the model sees, everywhere and whatever the
// thread's access level, until they are switched back on. The app writes the off list;
// this side watches it and rebuilds the tool list when it changes.

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
const offFile = () => join(configDir(), "tools-off.json")
const catalogFile = () => join(configDir(), "tools-catalog.json")

function switchedOff(): Set<string> {
  try {
    if (!existsSync(offFile())) return new Set()
    const value = JSON.parse(readFileSync(offFile(), "utf8")) as unknown
    return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [])
  } catch {
    return new Set()
  }
}

// The first sentence, which is what a person needs to decide.
const summary = (description: string) => {
  const first = description.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/)[0] ?? ""
  return first.length > 180 ? `${first.slice(0, 177)}…` : first
}

let lastCatalog = ""

export async function registerSwitches(ctx: Plugin.Context) {
  await ctx.tool.transform((editor) => {
    const off = switchedOff()
    const catalog = editor
      .list()
      .map((tool) => ({ id: tool.id, about: summary(tool.description ?? "") }))
      .sort((a, b) => a.id.localeCompare(b.id))
    const text = `${JSON.stringify(catalog, null, 1)}\n`
    if (text !== lastCatalog) {
      lastCatalog = text
      try {
        mkdirSync(configDir(), { recursive: true })
        writeFileSync(catalogFile(), text)
      } catch {
        // Settings just won't list them; the switches still work.
      }
    }
    for (const id of off) editor.remove(id)
  })

  // Rebuild the list when the app changes the switches. Watching the folder catches the
  // file being created, replaced or removed.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    mkdirSync(configDir(), { recursive: true })
    const watcher = watch(configDir(), (_event, name) => {
      if (name !== "tools-off.json") return
      clearTimeout(timer)
      timer = setTimeout(() => void ctx.tool.reload().catch(() => {}), 150)
    })
    watcher.unref?.()
    return () => watcher.close()
  } catch {
    return undefined
  }
}
