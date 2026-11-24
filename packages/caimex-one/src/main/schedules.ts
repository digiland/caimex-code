import { ipcMain } from "electron"
import { readConfig, writeConfig } from "./agents"

// Automations run on the service's automation engine. Since 2.4.1 they are on by default and
// switched by the top-level `automations` key; the earlier `experimental.automations` and
// `experimental.schedules` are no longer read, and the service reports them as removed settings.
// So scheduled work counts as on unless `automations` is false, and turning it on sets the key
// and drops the old ones. The service watches that file, so this takes effect without a restart.

export function registerSchedules() {
  ipcMain.handle("schedules:enabled", () => readConfig().value.automations !== false)
  ipcMain.handle("schedules:enable", () => {
    writeConfig(["automations"], true)
    const experimental = readConfig().value.experimental as Record<string, unknown> | undefined
    if (experimental && "automations" in experimental) writeConfig(["experimental", "automations"], undefined)
    if (experimental && "schedules" in experimental) writeConfig(["experimental", "schedules"], undefined)
  })
}
