// Keeps an installed app current from Caimex One's own feed: the `one-latest` release in
// digiland/caimex-code (`publish` in electron-builder.config.ts), never Caimex Code's. An update downloads in the background and
// installs when the app quits; the window offers to restart for it sooner.
//
// Only a packaged, signed app can update itself (macOS checks the new copy's signature
// against this one), so dev runs never check and unsigned builds just log the failure.
import { app, type BrowserWindow, ipcMain } from "electron"
import electronUpdater from "electron-updater"

const { autoUpdater } = electronUpdater

const HOURS = 60 * 60 * 1000

export type UpdateStatus = {
  status: "idle" | "checking" | "available" | "ready" | "up-to-date" | "error"
  version?: string
  message?: string
}

export function registerUpdates(window: () => BrowserWindow | undefined) {
  let ready: { version: string } | undefined
  const currentReady = () => ready
  const packaged = app.isPackaged && !process.env.CAIMEX_NO_UPDATES

  ipcMain.handle("update:state", () => ready)
  ipcMain.handle("update:install", () => {
    if (ready) autoUpdater.quitAndInstall()
  })
  ipcMain.handle("update:check", async (): Promise<UpdateStatus> => {
    if (!packaged) return { status: "idle", message: "Updates are only checked in installed builds." }
    const existing = currentReady()
    if (existing) return { status: "ready", version: existing.version }
    try {
      const result = await autoUpdater.checkForUpdates()
      const downloaded = currentReady()
      if (downloaded) return { status: "ready", version: downloaded.version }
      const next = result?.updateInfo?.version
      if (result?.isUpdateAvailable || (next && next !== app.getVersion()))
        return { status: "available", version: next }
      return { status: "up-to-date", version: app.getVersion() }
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error)
      return { status: "error", message }
    }
  })

  if (!packaged) return

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on("update-downloaded", (info) => {
    ready = { version: info.version }
    const win = window()
    if (win && !win.isDestroyed()) win.webContents.send("update:ready", ready)
  })
  // Its own logger prints whole HTTP responses; one line says enough (a release without
  // a Mac build, for one, is a 404 here until the next one).
  autoUpdater.logger = null
  autoUpdater.on("error", (error) => console.warn("[update]", error.message.split("\n")[0]))

  const check = () => void autoUpdater.checkForUpdates().catch(() => undefined)
  check()
  setInterval(check, 4 * HOURS).unref()
}
