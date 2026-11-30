import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"

// On macOS the secrets ask_secret collects live in the login keychain, written by
// Caimex One (main/secrets.ts) and read here, both through Apple's own `security` tool.
// The item's access list trusts the tool that made it, so reading back never prompts.
// Elsewhere they stay in ~/.config/caimex/secrets.json (mode 600).

export const KEYCHAIN_SERVICE = "caimex-secrets"
const SECURITY = "/usr/bin/security"

export const keychainAvailable = (platform: NodeJS.Platform = process.platform) => platform === "darwin"

export function keychainRead(name: string): string | undefined {
  if (!keychainAvailable()) return undefined
  try {
    const value = execFileSync(SECURITY, ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", name, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    })
    return value.replace(/\n$/, "")
  } catch {
    return undefined
  }
}

// `security -i` takes its command on stdin, so a value never shows in a process list;
// as hex (-X) it needs no quoting whatever it contains.
export function keychainWrite(name: string, value: string) {
  const hex = Buffer.from(value, "utf8").toString("hex")
  execFileSync(SECURITY, ["-i"], {
    input: `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${name} -X ${hex}\n`,
    stdio: ["pipe", "ignore", "ignore"],
    timeout: 5_000,
  })
}

// Secrets an older Caimex One saved in plaintext move into the keychain when this
// plugin starts (not when the app does: a service still running the old plugin reads
// only the file). A name leaves the file only once the keychain gives the same value
// back; the file goes once it holds nothing else.
export function migrateSecretsFile(file: string) {
  if (!keychainAvailable() || !existsSync(file)) return
  let all: Record<string, unknown>
  try {
    all = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
  } catch {
    return
  }
  const left: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(all)) {
    if (typeof value !== "string" || !/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) {
      left[name] = value
      continue
    }
    try {
      keychainWrite(name, value)
      if (keychainRead(name) !== value) left[name] = value
    } catch {
      left[name] = value
    }
  }
  if (Object.keys(left).length === 0) rmSync(file, { force: true })
  else if (Object.keys(left).length < Object.keys(all).length) {
    writeFileSync(file, `${JSON.stringify(left, null, 2)}\n`, { mode: 0o600 })
    chmodSync(file, 0o600)
  }
}
