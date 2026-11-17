import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ipcMain } from "electron"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"

// The person's own agents: profiles and bots with a name, a personality, instructions,
// a model and a level of access. They are real service agents, kept in the `agents`
// block of the service's global config, so they also work from the caimex command line
// and in any other client; the service watches the file and picks changes up live.

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
const file = () => join(configDir(), "opencode.jsonc")

export type AgentInput = {
  id: string
  description?: string
  system?: string
  model?: string
  color?: string
  permissions?: { action: string; resource: string; effect: "allow" | "ask" | "deny" }[]
}

export function readConfig() {
  const path = file()
  const text = existsSync(path) ? readFileSync(path, "utf8") : ""
  const errors: ParseError[] = []
  const value = (text ? parse(text, errors, { allowTrailingComma: true }) : {}) as Record<string, unknown> | undefined
  if (errors.length) throw new Error(`${path} isn't valid JSON; fix it before editing agents here.`)
  return { text, value: value ?? {} }
}

export function writeConfig(path: (string | number)[], value: unknown) {
  mkdirSync(configDir(), { recursive: true })
  const { text } = readConfig()
  const base = text.trim() ? text : `{\n  "$schema": "https://opencode.ai/config.json"\n}\n`
  writeFileSync(
    file(),
    applyEdits(base, modify(base, path, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } })),
  )
}

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function registerAgents() {
  // Only the agents this file defines: the service's own and plugin-made ones are
  // listed by the service itself and aren't editable here.
  ipcMain.handle("agents:list", () => {
    const agents = (readConfig().value.agents ?? {}) as Record<string, Record<string, unknown>>
    return Object.entries(agents).map(([id, agent]) => ({
      id,
      description: typeof agent.description === "string" ? agent.description : undefined,
      system: typeof agent.system === "string" ? agent.system : undefined,
      model: typeof agent.model === "string" ? agent.model : undefined,
      color: typeof agent.color === "string" ? agent.color : undefined,
      permissions: Array.isArray(agent.permissions) ? agent.permissions : undefined,
    }))
  })
  ipcMain.handle("agents:save", (_event, input: unknown) => {
    const agent = input as AgentInput
    if (!agent || typeof agent.id !== "string" || !ID.test(agent.id)) throw new Error("An agent needs a simple name")
    const value: Record<string, unknown> = { mode: "primary" }
    if (agent.description?.trim()) value.description = agent.description.trim()
    if (agent.system?.trim()) value.system = agent.system.trim()
    if (agent.model?.includes("/")) value.model = agent.model
    if (agent.color && /^#[0-9a-fA-F]{6}$/.test(agent.color)) value.color = agent.color
    if (agent.permissions?.length) value.permissions = agent.permissions
    writeConfig(["agents", agent.id], value)
  })
  // Tool servers (MCP) kept in the same config, so a connection made here survives a
  // restart and reaches the command line too. The window also adds it to the running
  // service directly, so it works straight away.
  ipcMain.handle("mcp:save", (_event, name: unknown, config: unknown) => {
    if (typeof name !== "string" || !/^[\w-]+$/.test(name) || !config || typeof config !== "object")
      throw new Error("Bad tool server")
    writeConfig(["mcp", "servers", name], config)
  })
  ipcMain.handle("mcp:remove", (_event, name: unknown) => {
    if (typeof name !== "string" || !/^[\w-]+$/.test(name)) throw new Error("Bad tool server")
    const servers = ((readConfig().value.mcp as { servers?: Record<string, unknown> } | undefined)?.servers ?? {}) as Record<
      string,
      unknown
    >
    if (name in servers) writeConfig(["mcp", "servers", name], undefined)
  })
  ipcMain.handle("agents:remove", (_event, id: unknown) => {
    if (typeof id !== "string" || !ID.test(id)) throw new Error("Unknown agent")
    writeConfig(["agents", id], undefined)
  })
}
