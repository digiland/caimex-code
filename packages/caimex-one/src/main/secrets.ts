import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ipcMain } from "electron"

// Answers to the work plugin's ask_secret tool. A secret goes from the card's password
// field straight into secrets.json (readable by this user only), where http_request
// fills in {{secret:NAME}}; it never passes through the conversation or the model.
// Declining leaves a marker the waiting tool looks for.

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
const secretsFile = () => join(configDir(), "secrets.json")
const NAME = /^[A-Z][A-Z0-9_]{1,63}$/

export function registerSecrets() {
  ipcMain.handle("secrets:save", (_event, name: unknown, value: unknown) => {
    if (typeof name !== "string" || !NAME.test(name)) throw new Error("Bad secret name")
    if (typeof value !== "string" || !value || value.length > 16_384) throw new Error("Bad secret")
    let all: Record<string, unknown> = {}
    try {
      if (existsSync(secretsFile())) all = JSON.parse(readFileSync(secretsFile(), "utf8")) as Record<string, unknown>
    } catch {
      throw new Error(`${secretsFile()} isn't valid JSON; fix or remove it first.`)
    }
    mkdirSync(configDir(), { recursive: true })
    writeFileSync(secretsFile(), `${JSON.stringify({ ...all, [name]: value }, null, 2)}\n`, { mode: 0o600 })
    chmodSync(secretsFile(), 0o600)
  })
  ipcMain.handle("secrets:decline", (_event, name: unknown) => {
    if (typeof name !== "string" || !NAME.test(name)) return
    const folder = join(configDir(), "secret-requests")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${name}.declined`), "")
  })
}
