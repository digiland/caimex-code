import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  protocol,
  shell,
} from "electron"
import { registerBrowser } from "./browser"
import { connect, type Connection } from "./daemon"
import { registerPlaces } from "./places"
import { registerAgents } from "./agents"
import { ensurePlugins } from "./plugins"
import { previewScheme, registerStudio, servePreview } from "./studio"
import { activeTheme, registerThemes } from "./themes"
import { registerFeedback } from "./feedback"
import { registerSchedules } from "./schedules"
import { registerTools } from "./tools"
import { registerSecrets } from "./secrets"
import { registerServiceUpdate } from "./service-update"
import { registerDictation } from "./dictation"
import { registerPermissions } from "./permissions"
import { registerUpdates } from "./updater"

// Set before ready so userData, the single-instance lock and the Dock label are this
// app's own. Dev runs get a separate name so they never contend with an installed build.
app.setName(app.isPackaged ? "Caimex One" : "Caimex One Dev")

if (!app.requestSingleInstanceLock()) app.quit()

// Windows ties notifications (and taskbar grouping) to an app user model id; without one
// they come from "electron.app.Caimex One". It must match the installer's appId.
if (process.platform === "win32") app.setAppUserModelId(app.isPackaged ? "zw.co.econetai.caimex.one" : process.execPath)

// The app icon for a window's title bar and taskbar on Linux, which take it from the
// window rather than from the package. Windows and macOS take it from the executable.
function windowIcon() {
  if (process.platform !== "linux") return undefined
  const file = app.isPackaged ? join(process.resourcesPath, "icon.png") : join(app.getAppPath(), "resources", "icon.png")
  const icon = nativeImage.createFromPath(file)
  return icon.isEmpty() ? undefined : icon
}

// Packaged builds serve the UI from oc://renderer rather than file://: the daemon's CORS
// allows that origin and not file://.
const RENDERER = { scheme: "oc", host: "renderer" }
const rendererRoot = join(import.meta.dirname, "../renderer")
protocol.registerSchemesAsPrivileged([
  { scheme: RENDERER.scheme, privileges: { secure: true, standard: true, supportFetchAPI: true, stream: true } },
  previewScheme,
])

function serveRenderer() {
  protocol.handle(RENDERER.scheme, (request) => {
    const url = new URL(request.url)
    const file = resolve(rendererRoot, `.${decodeURIComponent(url.pathname)}`)
    const inside = relative(rendererRoot, file)
    if (url.host !== RENDERER.host || inside.startsWith("..") || isAbsolute(inside))
      return new Response("Not found", { status: 404 })
    return net.fetch(pathToFileURL(file).toString())
  })
}

// Dev builds expose DevTools on localhost so the window can be inspected and
// screenshotted from scripts. Never in a packaged app. (9333 is Caimex Code's.)
if (!app.isPackaged) app.commandLine.appendSwitch("remote-debugging-port", process.env.CAIMEX_DEBUG_PORT ?? "9344")

// Dev only: a recording in place of the microphone, so dictation can be tested end to end.
if (!app.isPackaged && process.env.CAIMEX_FAKE_MIC) {
  app.commandLine.appendSwitch("use-fake-device-for-media-stream")
  app.commandLine.appendSwitch("use-fake-ui-for-media-stream")
  app.commandLine.appendSwitch("use-file-for-fake-audio-capture", process.env.CAIMEX_FAKE_MIC)
  // The audio service's sandbox can't read the file otherwise. Test runs only.
  app.commandLine.appendSwitch("disable-features", "AudioServiceSandbox")
}

let window: BrowserWindow | undefined

// Light, dark, or whatever macOS is doing. Kept on the main side as well as applied
// here, so the window opens in the right colours instead of flashing the other ones.
// Setting the app's theme source is all it takes: the page's own light/dark styles
// follow it, as do the title bar and native menus.
type Theme = "system" | "light" | "dark"
const GROUND = { light: "#f5f8fe", dark: "#0b0d12" }
const themeFile = () => join(app.getPath("userData"), "theme.json")
function savedTheme(): Theme {
  try {
    const value = (JSON.parse(readFileSync(themeFile(), "utf8")) as { theme?: unknown }).theme
    return value === "light" || value === "dark" ? value : "system"
  } catch {
    return "system"
  }
}
// A custom theme (themes.ts) brings its own appearance and canvas while it is on.
let forced: "light" | "dark" | undefined
const ground = () =>
  activeTheme()?.canvas ?? (nativeTheme.shouldUseDarkColors ? GROUND.dark : GROUND.light)
function applyTheme(theme: Theme) {
  nativeTheme.themeSource = forced ?? theme
  window?.setBackgroundColor(ground())
}
nativeTheme.on("updated", () => window?.setBackgroundColor(ground()))

function createWindow() {
  window = new BrowserWindow({
    title: "Caimex One",
    width: 1240,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    show: false,
    backgroundColor: ground(),
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 17 } }
      : { icon: windowIcon() }),
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  window.once("ready-to-show", () => window?.show())
  // The page's process can die (out of memory, a GPU fault). Load it again rather than
  // leave a blank window; give up after a few quick deaths in a row so it can't loop.
  let deaths: number[] = []
  window.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return
    deaths = [...deaths.filter((at) => Date.now() - at < 60_000), Date.now()]
    console.warn("[window] renderer gone:", details.reason)
    if (deaths.length <= 3) window?.webContents.reload()
  })
  window.on("closed", () => (window = undefined))
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: "deny" }
  })
  // The window only ever shows the app. A link or a script that tries to take the whole
  // window somewhere else opens in the browser instead (web pages) or goes nowhere.
  const home = process.env.ELECTRON_RENDERER_URL ?? `${RENDERER.scheme}://${RENDERER.host}/index.html`
  // Scheme and host, not URL.origin: a custom scheme's origin is the string "null".
  const where = (url: string) => {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}`
  }
  const origin = where(home)
  window.webContents.on("will-navigate", (event, url) => {
    if (where(url) === origin) return
    event.preventDefault()
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
  })
  void window.loadURL(home)
}

function focusWindow() {
  if (!window) return createWindow()
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

let currentConnection: Extract<Connection, { ok: true }> | undefined
ipcMain.handle("daemon:connect", async () => {
  // A packaged app brings the work roles along; the service loads them when it starts.
  try {
    ensurePlugins()
  } catch (error) {
    console.warn("[plugins] could not register the bundled plugins", error)
  }
  const result = await connect()
  if (result.ok) {
    if (currentConnection && currentConnection.url !== result.url) browser.disposeAll()
    currentConnection = result
  }
  return result
})
const browser = registerBrowser(() => window, () => currentConnection)
app.on("before-quit", () => browser.disposeAll())
registerPlaces()
registerStudio()
registerAgents()
registerSecrets()
registerServiceUpdate()
registerFeedback()
registerTools()
registerSchedules()
registerPermissions()
registerUpdates(() => window)
registerDictation({
  mainWindow: () => window,
  // The overlay is the same page, told by its hash to be the overlay.
  loadHud: (hud) =>
    void (process.env.ELECTRON_RENDERER_URL
      ? hud.loadURL(`${process.env.ELECTRON_RENDERER_URL}#hud`)
      : hud.loadURL(`${RENDERER.scheme}://${RENDERER.host}/index.html#hud`)),
})
registerThemes({
  window: () => window,
  onAppearance: (appearance) => {
    forced = appearance
    applyTheme(savedTheme())
  // Windows and Linux would otherwise get Electron's stock File/Edit/View menu bar, whose
  // accelerators take keys the app uses: Ctrl+Shift+R (force reload) is the role picker
  // here, Ctrl+R and Ctrl+W would reload or close the window. Text editing keys work
  // without a menu on both. macOS keeps the default app menu: it is where its Cut, Copy,
  // Paste and Quit live.
  if (process.platform !== "darwin") Menu.setApplicationMenu(null)
  },
})
ipcMain.handle("dialog:folder", async () => {
  if (!window) return undefined
  const result = await dialog.showOpenDialog(window, {
    title: "Choose a folder",
    properties: ["openDirectory", "createDirectory"],
  })
  return result.canceled ? undefined : result.filePaths[0]
})
// Only web links leave the app; anything else a renderer asks to open is refused.
ipcMain.handle("shell:open", (_event, url: unknown) => {
  if (typeof url === "string" && /^https?:\/\//.test(url)) return shell.openExternal(url)
})
ipcMain.handle("shell:reveal", (_event, path: unknown) => {
  if (typeof path === "string" && isAbsolute(path) && existsSync(path)) shell.showItemInFolder(path)
})
ipcMain.handle("theme:get", () => savedTheme())
ipcMain.handle("theme:set", (_event, theme: unknown) => {
  if (theme !== "system" && theme !== "light" && theme !== "dark") return
  applyTheme(theme)
  mkdirSync(app.getPath("userData"), { recursive: true })
  writeFileSync(themeFile(), JSON.stringify({ theme }))
  // Every window showing an appearance control follows the one that changed it.
  window?.webContents.send("theme:changed", theme)
})
ipcMain.handle("app:info", () => ({ version: app.getVersion(), packaged: app.isPackaged }))
ipcMain.handle("fs:exists", (_event, path: unknown) => typeof path === "string" && isAbsolute(path) && existsSync(path))

// A thread finished or is waiting on the person while the window was in the background.
// Clicking the notification brings that thread forward.
ipcMain.on("notify", (_event, input: { title?: unknown; body?: unknown; sessionID?: unknown }) => {
  if (window?.isFocused() || !Notification.isSupported()) return
  if (typeof input.title !== "string" || typeof input.body !== "string" || typeof input.sessionID !== "string") return
  const sessionID = input.sessionID
  const notification = new Notification({ title: input.title, body: input.body.slice(0, 240) })
  notification.on("click", () => {
    focusWindow()
    window?.webContents.send("thread:open", sessionID)
  })
  notification.show()
})

app.on("second-instance", focusWindow)

void app.whenReady().then(() => {
  serveRenderer()
  servePreview()
  applyTheme(savedTheme())
  // A packaged app takes its icon from the bundle; only a dev run needs one set.
  if (process.platform === "darwin" && !app.isPackaged) {
    const icon = nativeImage.createFromPath(join(app.getAppPath(), "resources", "dock.png"))
    if (!icon.isEmpty()) app.dock?.setIcon(icon)
  }
  createWindow()
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit()
})
