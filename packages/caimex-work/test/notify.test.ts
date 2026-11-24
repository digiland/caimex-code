import { describe, expect, test } from "bun:test"
import { notificationCommand, sendNotification } from "../src/tools"

describe("notificationCommand", () => {
  test("formats macOS osascript notification with escaped quotes and backslashes", () => {
    const spec = notificationCommand('Job "Alpha"', 'Done in C:\\work\nline 2', "darwin")
    expect(spec).toEqual({
      command: "osascript",
      args: [
        "-e",
        'display notification "Done in C:\\\\work line 2" with title "Job \\"Alpha\\""',
      ],
    })
  })

  test("formats Linux notify-send command with separate arguments", () => {
    const spec = notificationCommand("Approval needed", "Morning brief: bash (ls)", "linux")
    expect(spec).toEqual({
      command: "notify-send",
      args: ["Approval needed", "Morning brief: bash (ls)"],
    })
  })

  test("formats Windows PowerShell NotifyIcon script with single-quote escaping", () => {
    const spec = notificationCommand("It's ready", "Alice's report finished", "win32")
    expect(spec?.command).toBe("powershell.exe")
    expect(spec?.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"])
    const script = spec?.args[3] ?? ""
    expect(script).toContain("System.Windows.Forms.NotifyIcon")
    expect(script).toContain("'It''s ready'")
    expect(script).toContain("'Alice''s report finished'")
  })

  test("returns undefined on unsupported platforms", () => {
    expect(notificationCommand("Hello", "World", "freebsd")).toBeUndefined()
  })
})

describe("sendNotification", () => {
  test("returns graceful fallback on Linux when notify-send is unavailable", async () => {
    const result = await sendNotification("Done", "Task finished", {
      platform: "linux",
      run: async () => {
        throw new Error("spawn notify-send ENOENT")
      },
    })
    expect(result).toContain("notify-send")
  })

  test("returns unsupported message on unsupported platforms", async () => {
    const result = await sendNotification("Done", "Task finished", { platform: "freebsd" })
    expect(result).toContain("not supported")
  })

  test("returns confirmation when runner succeeds", async () => {
    const calls: Array<{ command: string; args: string[] }> = []
    const result = await sendNotification("Done", "Task finished", {
      platform: "win32",
      run: async (command, args) => {
        calls.push({ command, args })
      },
    })
    expect(result).toBe("Notification shown.")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.command).toBe("powershell.exe")
  })
})
