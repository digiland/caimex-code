import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ipcMain } from "electron"

// Answers to the work plugin's ask_secret tool. A secret goes from the card's password
// field straight into storage, where http_request fills in {{secret:NAME}}; it never
// passes through the conversation or the model. Declining leaves a marker the waiting
// tool looks for; saving leaves one too (with no value in it).
//
// On macOS that storage is the login keychain (service "caimex-secrets", one item per
// name), written and read through Apple's `security` tool so the work plugin can read
// it back without a prompt (caimex-work/src/keychain.ts). Elsewhere it is secrets.json,
// readable by this user only. The work plugin moves secrets older builds left in the
// file into the keychain when it starts.

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
const secretsFile = () => join(configDir(), "secrets.json")
const requests = () => join(configDir(), "secret-requests")
const NAME = /^[A-Z][A-Z0-9_]{1,63}$/
const SERVICE = "caimex-secrets"
const SECURITY = "/usr/bin/security"
const keychain = process.platform === "darwin"

// `security -i` reads its command from stdin, so the value never shows in a process
// list; as hex (-X) it needs no quoting whatever it contains.
function keychainWrite(name: string, value: string) {
  const hex = Buffer.from(value, "utf8").toString("hex")
  return new Promise<void>((resolve, reject) => {
    const child = spawn(SECURITY, ["-i"], { stdio: ["pipe", "ignore", "pipe"] })
    let error = ""
    child.stderr.on("data", (chunk) => (error += String(chunk)))
    child.on("error", reject)
    child.on("close", (code) =>
      code === 0 && !error.trim() ? resolve() : reject(new Error(error.trim() || "The keychain refused the secret")),
    )
    child.stdin.end(`add-generic-password -U -s ${SERVICE} -a ${name} -X ${hex}\n`)
  })
}

function readFile(): Record<string, unknown> {
  if (!existsSync(secretsFile())) return {}
  try {
    return JSON.parse(readFileSync(secretsFile(), "utf8")) as Record<string, unknown>
  } catch {
    throw new Error(`${secretsFile()} isn't valid JSON; fix or remove it first.`)
  }
}

function writeFile(all: Record<string, unknown>) {
  mkdirSync(configDir(), { recursive: true })
  writeFileSync(secretsFile(), `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 })
  chmodSync(secretsFile(), 0o600)
}

export function registerSecrets() {
  ipcMain.handle("secrets:save", async (_event, name: unknown, value: unknown) => {
    if (typeof name !== "string" || !NAME.test(name)) throw new Error("Bad secret name")
    if (typeof value !== "string" || !value || value.length > 16_384) throw new Error("Bad secret")
    if (keychain) {
      await keychainWrite(name, value)
      // A copy left in the file from an older build would go stale; drop it.
      const all = existsSync(secretsFile()) ? readFile() : {}
      if (name in all) {
        delete all[name]
        if (Object.keys(all).length) writeFile(all)
        else rmSync(secretsFile(), { force: true })
      }
    } else writeFile({ ...readFile(), [name]: value })
    mkdirSync(requests(), { recursive: true })
    writeFileSync(join(requests(), `${name}.saved`), "")
  })
  ipcMain.handle("secrets:decline", (_event, name: unknown) => {
    if (typeof name !== "string" || !NAME.test(name)) return
    mkdirSync(requests(), { recursive: true })
    writeFileSync(join(requests(), `${name}.declined`), "")
  })
}
