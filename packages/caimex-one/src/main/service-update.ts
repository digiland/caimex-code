import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { ipcMain, net } from "electron"
import { installedCli } from "./daemon"

const exec = promisify(execFile)

// Keeping the Caimex service current (option B): the app looks up the newest Caimex
// release now and then, and when the running service is older and the `caimex` command
// line is installed, the status bar offers to update it. Updating runs `caimex upgrade`
// (the CLI's own installer, whatever way it was installed) and then restarts the
// service on the new version; the window reconnects on its own.
//
// A packaged app's built-in service isn't upgraded here: it comes with app updates.

const RELEASES = "https://api.github.com/repos/digiland/caimex-code/releases/latest"
const HOURS = 60 * 60 * 1000
let cached: { at: number; latest?: string } | undefined

async function latest() {
  if (cached && Date.now() - cached.at < 6 * HOURS) return cached.latest
  try {
    const response = await net.fetch(RELEASES, {
      headers: { accept: "application/vnd.github+json", "user-agent": "caimex-one" },
    })
    if (!response.ok) return cached?.latest
    const body = (await response.json()) as { tag_name?: string; prerelease?: boolean; draft?: boolean }
    const tag = body.tag_name ?? ""
    // Only a CLI release (vX.Y.Z): Caimex One's own releases are one-v… and never "latest".
    const version = /^v\d+\.\d+\.\d+$/.test(tag) && !body.prerelease && !body.draft ? tag.slice(1) : undefined
    cached = { at: Date.now(), latest: version }
    return version
  } catch {
    return cached?.latest
  }
}

export function registerServiceUpdate() {
  ipcMain.handle("service-update:check", async () => ({ installed: !!installedCli(), latest: await latest() }))

  ipcMain.handle("service-update:run", async () => {
    const cli = installedCli()
    if (!cli) throw new Error("The Caimex command line isn't installed, so there is nothing to upgrade here.")
    const run = (args: string[], timeout: number) => exec(cli, args, { windowsHide: true, timeout })
    try {
      await run(["upgrade"], 5 * 60_000)
    } catch (error) {
      const detail = error instanceof Error ? error.message.split("\n").find(Boolean) : String(error)
      throw new Error(`caimex upgrade didn't finish: ${detail}`)
    }
    // The upgraded binary takes over: stop the old service and start the new one with it.
    await run(["service", "stop"], 90_000).catch(() => undefined)
    await run(["service", "start"], 60_000)
    cached = undefined
  })
}
