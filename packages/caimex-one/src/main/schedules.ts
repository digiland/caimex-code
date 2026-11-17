import { ipcMain } from "electron"
import { readConfig, writeConfig } from "./agents"

// Scheduled work runs on the service's own scheduler, which is off until
// `experimental.schedules` is set in its global config. The service watches that file,
// so turning it on here takes effect without a restart.

export function registerSchedules() {
  ipcMain.handle("schedules:enabled", () => {
    const experimental = readConfig().value.experimental as { schedules?: boolean } | undefined
    return experimental?.schedules === true
  })
  ipcMain.handle("schedules:enable", () => writeConfig(["experimental", "schedules"], true))
}
