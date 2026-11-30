import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { promisify } from "node:util"
import { app } from "electron"

const exec = promisify(execFile)

export type Connection = { ok: true; url: string; username: string; password: string } | { ok: false; error: string }

// The daemon is the v2 CLI built from this repo (packages/cli). A packaged app carries
// its own copy, built from the same release (see electron-builder.config.ts); a dev run
// uses the installed CLI. Either way `service start` reaches the one background daemon,
// so the app, the CLI and Caimex Desktop share its sessions.
const EXE = process.platform === "win32" ? ".exe" : ""

// Where `caimex` is on the PATH (an npm install puts it there), or undefined.
function onPath() {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  // npm's Windows shims are .cmd files, which execFile can't run; the real binary sits
  // beside them in node_modules (npm/caimex/install.mjs puts it at bin/caimex.exe).
  const names = process.platform === "win32" ? ["caimex.exe"] : ["caimex"]
  for (const dir of dirs) for (const name of names) if (existsSync(join(dir, name))) return join(dir, name)
  if (process.platform === "win32" && process.env.APPDATA) {
    const npm = join(process.env.APPDATA, "npm", "node_modules", "caimex", "bin", "caimex.exe")
    if (existsSync(npm)) return npm
  }
  return undefined
}

// The `caimex` command line the person installed, if any: install.sh puts it in
// ~/.local/bin on every platform; npm puts it on the PATH.
export function installedCli() {
  const local = join(homedir(), ".local", "bin", `caimex${EXE}`)
  return existsSync(local) ? local : onPath()
}

function binary() {
  const override = process.env.CAIMEX_CLI_PATH
  if (override) return override
  if (app.isPackaged) return join(process.resourcesPath, `caimex-cli${EXE}`)
  return installedCli() ?? join(homedir(), ".local", "bin", `caimex${EXE}`)
}

async function run(path: string, args: string[]) {
  const { stdout } = await exec(path, args, { windowsHide: true, timeout: 30_000 })
  return stdout.trim()
}

// This fork's CLI spells it `service password`; upstream's published one groups it
// under `service get`.
async function password(path: string) {
  for (const args of [
    ["service", "password"],
    ["service", "get", "password"],
  ]) {
    const value = await run(path, args).catch(() => "")
    if (value) return value
  }
  throw new Error("The daemon did not return a password")
}

// Stops the daemon so it rereads its config (plugins) on the next start. Every client's
// running work stops with it. The caller reconnects, which starts it again.
export async function stop() {
  const path = binary()
  const { stdout } = await exec(path, ["service", "stop"], { windowsHide: true, timeout: 90_000 })
  return stdout.trim()
}

export async function connect(): Promise<Connection> {
  const path = binary()
  if (!existsSync(path))
    return {
      ok: false,
      error: app.isPackaged
        ? "The Caimex service that comes with Caimex One is missing. Reinstall Caimex One to get it back."
        : `Daemon binary not found at ${path}. Install the Caimex CLI, or set CAIMEX_CLI_PATH to it.`,
    }
  try {
    // Join a service that is already running, whichever copy started it (the CLI, Caimex
    // Code, an older or newer release). `service start` replaces a running service whose
    // version differs from this binary's, which would stop everyone's work in progress;
    // `service status` only looks, and answers "stopped" when there is none.
    const running = (await run(path, ["service", "status"]).catch(() => ""))
      .split(/\s+/)
      .find((part) => part.startsWith("http"))
    const url =
      running ?? (await run(path, ["service", "start"])).split(/\s+/).find((part) => part.startsWith("http"))
    if (!url) throw new Error("`service start` did not print a URL")
    return { ok: true, url: url.replace(/\/$/, ""), username: "opencode", password: await password(path) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
