import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, Notification, screen, systemPreferences } from "electron"
import { connect, type Connection } from "./daemon"
import { chatRoot } from "./places"

// Dictation, anywhere on the Mac. Press the shortcut, speak, press it again: what you
// said is typed where you were typing, in any app. A small overlay shows the words as
// they come (it never takes focus, so the app you're in stays in front).
//
// The words come from the Caimex gateway through the service's caimex-voice plugin, which
// picks a speech model the gateway has enabled (and keeps the key). The overlay cuts your
// speech at natural pauses and each piece is transcribed while you go on talking, so by
// the time you stop only the last few seconds are left to do.
//
// Then, here: your word replacements, and the paste. Code editors and terminals get your
// exact words; everywhere else the style you chose (by default "clean": no ums, and
// "Tuesday, no, Thursday" comes out as Thursday).

export type Replacement = { from: string; to: string }
export type DictationSettings = {
  // Dictating into other apps (global shortcut, overlay, paste). Off for now: dictation
  // works inside Caimex One only. Nothing in Settings turns it on yet.
  everywhere: boolean
  shortcut: string
  // "toggle": press to start, press again to finish. The in-app mic also does hold-to-talk.
  style: "clean" | "verbatim" | "custom"
  instructions: string
  // A gateway model id, "chat:<id>", or "" for the best one available.
  model: string
  vocabulary: string[]
  replacements: Replacement[]
  // Exact words where formatting would get in the way.
  exactIn: string[]
  keepDays: number
  sounds: boolean
}

const DEFAULTS: DictationSettings = {
  everywhere: false,
  shortcut: "Alt+Space",
  style: "clean",
  instructions: "",
  model: "",
  vocabulary: [],
  replacements: [],
  exactIn: ["Terminal", "iTerm2", "Warp", "Ghostty", "Code", "Cursor", "Xcode", "Zed", "WezTerm", "Alacritty"],
  keepDays: 7,
  sounds: true,
}

export type Dictated = {
  id: string
  at: number
  text: string
  raw: string
  app?: string
  model?: string
  seconds: number
  // Where it went: pasted into an app, put in Caimex One's composer, or left on the clipboard.
  went: "pasted" | "composer" | "copied"
}

const exec = promisify(execFile)
const settingsFile = () => join(app.getPath("userData"), "dictation.json")
const historyFile = () => join(app.getPath("userData"), "dictation-history.json")

function readJSON<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T
  } catch {
    return fallback
  }
}

export const settings = (): DictationSettings => ({ ...DEFAULTS, ...readJSON<Partial<DictationSettings>>(settingsFile(), {}) })

function history(): Dictated[] {
  const keep = settings().keepDays * 24 * 60 * 60 * 1000
  return readJSON<Dictated[]>(historyFile(), []).filter((item) => Date.now() - item.at < keep)
}
function remember(item: Dictated) {
  mkdirSync(app.getPath("userData"), { recursive: true })
  writeFileSync(historyFile(), JSON.stringify([item, ...history()].slice(0, 2000)))
}

// ---- the service ------------------------------------------------------------------

let connection: Extract<Connection, { ok: true }> | undefined
async function service() {
  if (connection) return connection
  const result = await connect()
  if (!result.ok) throw new Error(result.error)
  connection = result
  return result
}

async function rpc<T>(method: string, input: unknown): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { url, username, password } = await service()
    const target = new URL(`${url}/api/rpc/caimexvoice/${method}`)
    mkdirSync(chatRoot(), { recursive: true })
    target.searchParams.set("location[directory]", chatRoot())
    try {
      const response = await fetch(target, {
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ input }),
      })
      const body = (await response.json().catch(() => ({}))) as { output?: T; message?: string }
      if (!response.ok) throw new Error((body.message ?? `The service answered ${response.status}`).replace(/^The gateway answered \d+:\s*/, ""))
      return body.output as T
    } catch (error) {
      // The service may have moved; ask again once.
      if (attempt === 0 && error instanceof TypeError) {
        connection = undefined
        continue
      }
      throw error
    }
  }
  throw new Error("The service didn't answer")
}

// What a piece of speech says, in the chosen style.
async function transcribe(input: { audio: string; exact: boolean }) {
  const chosen = settings()
  const style = input.exact ? "verbatim" : chosen.style === "custom" ? chosen.instructions.trim() || "clean" : chosen.style
  return rpc<{ text: string; model?: string }>("transcribe", {
    audio: input.audio,
    mime: "audio/wav",
    ...(chosen.model ? { model: chosen.model } : {}),
    ...(chosen.vocabulary.length ? { prompt: chosen.vocabulary.join(", ") } : {}),
    style,
  })
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
export function applyReplacements(text: string, replacements: Replacement[]) {
  return replacements.reduce(
    (out, { from, to }) =>
      from.trim() ? out.replace(new RegExp(`(?<![\\w])${escapeRegExp(from.trim())}(?![\\w])`, "gi"), to) : out,
    text,
  )
}

// ---- where the words go -------------------------------------------------------------

async function frontApp() {
  if (process.platform !== "darwin") return undefined
  try {
    const { stdout } = await exec(
      "osascript",
      ["-e", 'tell application "System Events" to get name of first application process whose frontmost is true'],
      { timeout: 1500 },
    )
    return stdout.trim() || undefined
  } catch {
    return undefined
  }
}

// Paste where the person was typing, then give them their clipboard back.
async function paste(text: string): Promise<"pasted" | "copied"> {
  // Everything on the clipboard (text, rich text, images), to put back afterwards.
  const before = await clipboard.read().catch(() => [])
  await clipboard.writeText(text)
  if (process.platform !== "darwin") return "copied"
  try {
    await exec("osascript", ["-e", 'tell application "System Events" to keystroke "v" using command down'], {
      timeout: 3000,
    })
  } catch {
    // Not allowed to type yet: leave it on the clipboard and say how to allow it.
    return "copied"
  }
  setTimeout(() => {
    void clipboard.readText().then((now) => {
      // Something else was copied meanwhile; that wins.
      if (now !== text) return
      if (before.length) void clipboard.write(before)
      else clipboard.clear()
    })
  }, 900)
  return "pasted"
}

// ---- the overlay ------------------------------------------------------------------

let hud: BrowserWindow | undefined
let state: "idle" | "recording" | "finishing" = "idle"
let session: { app?: string; exact: boolean; started: number; target: "app" | "composer" } | undefined
let last: string | undefined
let onHudLost: (() => void) | undefined
let hudReady: Promise<void> = Promise.resolve()

function hudWindow(load: (window: BrowserWindow) => void) {
  if (hud && !hud.isDestroyed()) return hud
  hud = new BrowserWindow({
    width: 460,
    height: 132,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  hud.setAlwaysOnTop(true, "screen-saver")
  hud.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  hud.setIgnoreMouseEvents(true)
  // Ready once its page has loaded. A later load means it reloaded (or crashed) and lost
  // whatever it was recording: don't wait for it.
  let loaded = false
  hudReady = new Promise((resolve) =>
    hud!.webContents.on("did-finish-load", () => {
      if (loaded) onHudLost?.()
      loaded = true
      resolve()
    }),
  )
  hud.webContents.on("render-process-gone", () => {
    hud = undefined
    onHudLost?.()
  })
  load(hud)
  hud.on("closed", () => (hud = undefined))
  return hud
}

function placeHud(window: BrowserWindow) {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const area = display.workArea
  const [width, height] = window.getSize()
  window.setPosition(Math.round(area.x + (area.width - width) / 2), Math.round(area.y + area.height - height - 28))
}

export function registerDictation(input: {
  mainWindow: () => BrowserWindow | undefined
  loadHud: (window: BrowserWindow) => void
}) {
  const send = (channel: string, ...args: unknown[]) => hud?.webContents.send(channel, ...args)

  async function start(target: "app" | "composer" = "app") {
    if (state !== "idle") return
    if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("microphone") === "denied") {
      new Notification({
        title: "Caimex One can't hear you",
        body: "Turn on the microphone for Caimex One in System Settings → Privacy & Security → Microphone.",
      }).show()
      return
    }
    state = "recording"
    // Have the service look up the speech models now, not when the first words arrive.
    void rpc("models", {}).catch(() => {})
    const frontmost = target === "app" ? await frontApp() : undefined
    const exact = !!frontmost && settings().exactIn.some((name) => frontmost.toLowerCase().includes(name.toLowerCase()))
    session = { app: frontmost, exact, started: Date.now(), target }
    const window = hudWindow(input.loadHud)
    await hudReady
    if (state !== "recording") return
    placeHud(window)
    window.showInactive()
    send("dictation:start", { app: frontmost, exact, sounds: settings().sounds })
    // Esc cancels while recording into another app, wherever the focus is. Into Caimex One
    // itself the window handles Esc, and nothing else on the Mac loses it meanwhile.
    if (target === "app") globalShortcut.register("Escape", () => cancel())
  }

  let watchdog: ReturnType<typeof setTimeout> | undefined
  function finish() {
    if (state !== "recording") return
    state = "finishing"
    globalShortcut.unregister("Escape")
    send("dictation:finish")
    // Never stuck: a finish that takes this long has gone wrong somewhere.
    clearTimeout(watchdog)
    watchdog = setTimeout(() => {
      if (state !== "finishing") return
      new Notification({ title: "Dictation took too long", body: "Nothing was typed. Try again." }).show()
      cancel()
    }, 45_000)
  }
  onHudLost = () => {
    if (state !== "idle") reset()
  }

  function cancel() {
    if (state === "idle") return
    globalShortcut.unregister("Escape")
    send("dictation:cancel")
    reset()
  }

  function reset() {
    clearTimeout(watchdog)
    globalShortcut.unregister("Escape")
    state = "idle"
    session = undefined
    setTimeout(() => {
      if (state === "idle") hud?.hide()
    }, 250)
  }

  // With Caimex One itself in front, the words go straight into its message box.
  const toggle = () => {
    if (state === "recording") return finish()
    if (state !== "idle") return
    const ours = !!input.mainWindow()?.isFocused()
    void start(ours ? "composer" : "app")
  }

  async function deliver(raw: string, model?: string) {
    const current = session
    reset()
    const text = applyReplacements(raw, settings().replacements).trim()
    if (!text || !current) return
    last = text
    let went: Dictated["went"] = "copied"
    if (current.target === "composer") {
      input.mainWindow()?.webContents.send("dictation:insert", text)
      went = "composer"
    } else {
      went = await paste(text)
      if (went === "copied")
        new Notification({
          title: "Dictation is on the clipboard",
          body: "Press ⌘V to paste it. To have Caimex One paste for you, allow it under System Settings → Privacy & Security → Accessibility.",
        }).show()
    }
    remember({
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      text,
      raw,
      app: current.app,
      model,
      seconds: Math.round((Date.now() - current.started) / 1000),
      went,
    })
    input.mainWindow()?.webContents.send("dictation:history")
  }

  // ---- shortcuts ------------------------------------------------------------------
  let registered: string | undefined
  let registeredPasteLast = false
  function bind() {
    if (registered) globalShortcut.unregister(registered)
    registered = undefined
    if (registeredPasteLast) {
      globalShortcut.unregister("Alt+Shift+V")
      registeredPasteLast = false
    }
    const shortcut = settings().shortcut
    // Inside Caimex One the window handles the shortcut itself (composer.tsx).
    if (!shortcut || !settings().everywhere) return { ok: true }
    try {
      if (globalShortcut.register(shortcut, toggle)) {
        registered = shortcut
        // Paste the last dictation again (as Hex does).
        registeredPasteLast = globalShortcut.register("Alt+Shift+V", () => {
          if (last) void paste(last)
        })
        return { ok: true }
      }
    } catch {
      // not a shortcut Electron understands
    }
    return { ok: false, error: `${shortcut} is taken by another app, or isn't a shortcut macOS allows.` }
  }
  app.whenReady().then(() => {
    bind()
    if (!settings().everywhere) return
    // Made now and kept hidden, so the first dictation doesn't wait for it to load.
    hudWindow(input.loadHud)
  })
  app.on("will-quit", () => globalShortcut.unregisterAll())

  // ---- from the windows -------------------------------------------------------------
  ipcMain.handle("dictation:transcribe", (_event, audio: unknown, exact: unknown) => {
    if (typeof audio !== "string" || audio.length > 30 * 1024 * 1024) throw new Error("Bad audio")
    return transcribe({ audio, exact: exact === true || !!session?.exact })
  })
  ipcMain.on("dictation:done", (_event, text: unknown, model: unknown) =>
    void deliver(typeof text === "string" ? text : "", typeof model === "string" ? model : undefined),
  )
  ipcMain.on("dictation:failed", (_event, message: unknown) => {
    reset()
    if (typeof message === "string" && message) new Notification({ title: "Dictation didn't work", body: message }).show()
  })
  ipcMain.on("dictation:cancel", () => cancel())
  // Only ever finishes: never starts one by accident.
  ipcMain.handle("dictation:finish", () => finish())
  ipcMain.handle("dictation:toggle", (_event, target: unknown) => {
    if (target === "composer" && state === "idle") return void start("composer")
    toggle()
  })
  // The in-app mic records in the main window itself and only needs the words back.
  ipcMain.handle("dictation:remember", (_event, text: unknown, raw: unknown, seconds: unknown, model: unknown) => {
    if (typeof text !== "string" || !text.trim()) return
    last = text
    remember({
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      text,
      raw: typeof raw === "string" ? raw : text,
      app: "Caimex One",
      model: typeof model === "string" ? model : undefined,
      seconds: typeof seconds === "number" ? seconds : 0,
      went: "composer",
    })
  })
  ipcMain.handle("dictation:replace", (_event, text: unknown) =>
    typeof text === "string" ? applyReplacements(text, settings().replacements) : "",
  )
  ipcMain.handle("dictation:settings", () => settings())
  ipcMain.handle("dictation:save", (_event, next: unknown) => {
    if (!next || typeof next !== "object") throw new Error("Bad settings")
    const merged = { ...settings(), ...(next as Partial<DictationSettings>) }
    mkdirSync(app.getPath("userData"), { recursive: true })
    writeFileSync(settingsFile(), JSON.stringify(merged, null, 2))
    return bind()
  })
  ipcMain.handle("dictation:models", () =>
    rpc<{ stt: { id: string; description?: string }[] }>("models", {}).then((result) => result.stt),
  )
  ipcMain.handle("dictation:history", () => history())
  ipcMain.handle("dictation:forget", (_event, id: unknown) => {
    const kept = id === "all" ? [] : history().filter((item) => item.id !== id)
    writeFileSync(historyFile(), JSON.stringify(kept))
  })
  ipcMain.handle("dictation:paste", (_event, text: unknown) => (typeof text === "string" ? paste(text) : "copied"))
  ipcMain.handle("dictation:canPaste", () =>
    process.platform === "darwin" ? systemPreferences.isTrustedAccessibilityClient(false) : false,
  )
  ipcMain.handle("dictation:askPaste", () =>
    process.platform === "darwin" ? systemPreferences.isTrustedAccessibilityClient(true) : false,
  )
  if (!existsSync(app.getPath("userData"))) mkdirSync(app.getPath("userData"), { recursive: true })
}
