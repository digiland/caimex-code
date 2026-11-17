import { ipcMain, shell, systemPreferences } from "electron"

// macOS keeps three of the things this app can do behind its own panes: the microphone,
// screen recording and Accessibility. The status can be read here, and the microphone
// can be asked for, but the panes themselves are the only place a switch can be flipped,
// so this is also the one place their links live.

export type PermissionState = "granted" | "denied" | "not-determined" | "restricted" | "unknown"

const PANES = {
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  notifications: "x-apple.systempreferences:com.apple.preference.notifications",
} as const

const isPane = (name: string): name is keyof typeof PANES => name in PANES

export function registerPermissions() {
  ipcMain.handle("permissions:get", () => {
    if (process.platform !== "darwin")
      return { microphone: "granted", screen: "granted", accessibility: "granted" } satisfies Record<string, string>
    return {
      microphone: systemPreferences.getMediaAccessStatus("microphone") as PermissionState,
      screen: systemPreferences.getMediaAccessStatus("screen") as PermissionState,
      accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied",
    } satisfies Record<string, PermissionState>
  })
  ipcMain.handle("permissions:open", (_event, name: unknown) => {
    if (typeof name !== "string" || !isPane(name)) return
    if (process.platform === "darwin") void shell.openExternal(PANES[name])
  })
  // The microphone has a system prompt; Accessibility only opens its own, and the result
  // arrives as a change in status, so both are re-read afterwards.
  ipcMain.handle("permissions:ask", async (_event, name: unknown) => {
    if (process.platform !== "darwin") return
    if (name === "microphone") return systemPreferences.askForMediaAccess("microphone")
    if (name === "accessibility") systemPreferences.isTrustedAccessibilityClient(true)
  })
}
