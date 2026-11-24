import { ipcMain } from "electron"
import { readConfig, writeConfig } from "./agents"

// Automations run on the service's automation engine, which is off in release builds until
// `experimental.automations` is set in its global config. The service still reads the
// earlier name, `experimental.schedules`, so configs turned on before the rename keep
// working. The service watches that file, so turning it on takes effect without a restart.

export function registerSchedules() {
  ipcMain.handle("schedules:enabled", () => {
    const experimental = readConfig().value.experimental as { automations?: boolean; schedules?: boolean } | undefined
    return (experimental?.automations ?? experimental?.schedules) === true
  })
  ipcMain.handle("schedules:enable", () => writeConfig(["experimental", "automations"], true))
}
