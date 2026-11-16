import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ipcMain, type BrowserWindow } from "electron"

// Themes beyond Caimex's own light and dark: two colours, optional single colours and
// optional CSS, kept as files in the service's config folder so an agent (the work
// plugin's app_theme tool) can make one as easily as the person can in Settings. The
// window follows the files as they change.
//
// The CSS is a stylesheet the app itself applies, so it is guarded here before it gets
// anywhere near the page: nothing in it may load anything. A theme written by an agent
// that read the wrong web page could otherwise send what's on screen elsewhere through
// a background image.

export type ThemeFile = {
  id: string
  name: string
  appearance?: "light" | "dark"
  canvas?: string
  accent?: string
  colors?: Record<string, string>
  css?: string
}

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
const themesDir = () => join(configDir(), "themes")
const activeFile = () => join(configDir(), "one-theme.json")
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const HEX = /^#[0-9a-fA-F]{6}$/

/** Drops every way a stylesheet can make a request. */
export function guardCss(css: string) {
  return css
    .slice(0, 50_000)
    .replace(/\\/g, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/image-set\([^)]*\)/gi, "none")
    .replace(/\bsrc\([^)]*\)/gi, "none")
    .replace(/url\(\s*(["']?)(?!data:|#)[^)]*\)/gi, "none")
    .replace(/<\/?style/gi, "")
}

function clean(id: string, raw: unknown): ThemeFile | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const value = raw as Record<string, unknown>
  if (typeof value.name !== "string" || !value.name.trim()) return undefined
  const theme: ThemeFile = { id, name: value.name.trim().slice(0, 60) }
  if (value.appearance === "light" || value.appearance === "dark") theme.appearance = value.appearance
  if (typeof value.canvas === "string" && HEX.test(value.canvas)) theme.canvas = value.canvas.toLowerCase()
  if (typeof value.accent === "string" && HEX.test(value.accent)) theme.accent = value.accent.toLowerCase()
  if (value.colors && typeof value.colors === "object") {
    const colors = Object.fromEntries(
      Object.entries(value.colors as Record<string, unknown>).filter(
        (entry): entry is [string, string] =>
          /^[a-z-]+$/.test(entry[0]) && typeof entry[1] === "string" && HEX.test(entry[1]),
      ),
    )
    if (Object.keys(colors).length) theme.colors = colors
  }
  if (typeof value.css === "string" && value.css.trim()) theme.css = guardCss(value.css)
  return theme
}

export function listThemes(): ThemeFile[] {
  if (!existsSync(themesDir())) return []
  return readdirSync(themesDir())
    .filter((file) => file.endsWith(".json") && ID.test(file.slice(0, -5)))
    .flatMap((file) => {
      try {
        const theme = clean(file.slice(0, -5), JSON.parse(readFileSync(join(themesDir(), file), "utf8")))
        return theme ? [theme] : []
      } catch {
        return []
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

function activeID(): string | null {
  try {
    const value = (JSON.parse(readFileSync(activeFile(), "utf8")) as { active?: unknown }).active
    return typeof value === "string" && ID.test(value) ? value : null
  } catch {
    return null
  }
}

export const activeTheme = () => {
  const id = activeID()
  return id ? listThemes().find((theme) => theme.id === id) : undefined
}

// Light or dark, from what the theme says or how bright its canvas is.
export function appearanceOf(theme: ThemeFile): "light" | "dark" {
  if (theme.appearance) return theme.appearance
  if (!theme.canvas) return "dark"
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(theme.canvas!.slice(at, at + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  // The same line the window draws (renderer/src/themes.ts).
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.22 ? "light" : "dark"
}

function useTheme(id: string | null) {
  mkdirSync(configDir(), { recursive: true })
  writeFileSync(activeFile(), JSON.stringify({ active: id }))
}

export function registerThemes(input: {
  window: () => BrowserWindow | undefined
  // The theme's appearance wins over Light/Dark/Match macOS while it is on.
  onAppearance: (appearance: "light" | "dark" | undefined) => void
}) {
  const state = () => {
    const active = activeTheme()
    return { active: active ?? null, themes: listThemes() }
  }
  let last = ""
  const push = () => {
    const next = state()
    const text = JSON.stringify(next)
    if (text === last) return
    last = text
    input.onAppearance(next.active ? appearanceOf(next.active) : undefined)
    input.window()?.webContents.send("themes:changed", next)
  }

  ipcMain.handle("themes:get", () => state())
  ipcMain.handle("themes:use", (_event, id: unknown) => {
    if (id !== null && (typeof id !== "string" || !ID.test(id))) return
    useTheme(id as string | null)
    push()
  })
  ipcMain.handle("themes:save", (_event, raw: unknown) => {
    const id = (raw as { id?: unknown })?.id
    if (typeof id !== "string" || !ID.test(id) || id === "caimex") throw new Error("Bad theme id")
    const theme = clean(id, raw)
    if (!theme) throw new Error("A theme needs a name")
    mkdirSync(themesDir(), { recursive: true })
    const { id: _, ...file } = theme
    writeFileSync(join(themesDir(), `${id}.json`), `${JSON.stringify(file, null, 2)}\n`)
    useTheme(id)
    push()
  })
  ipcMain.handle("themes:remove", (_event, id: unknown) => {
    if (typeof id !== "string" || !ID.test(id)) return
    rmSync(join(themesDir(), `${id}.json`), { force: true })
    if (activeID() === id) useTheme(null)
    push()
  })

  // The files change from outside too: the agent's tool, or the person's editor.
  let timer: ReturnType<typeof setTimeout> | undefined
  const soon = () => {
    clearTimeout(timer)
    timer = setTimeout(push, 120)
  }
  const watchers: FSWatcher[] = []
  const follow = () => {
    for (const watcher of watchers.splice(0)) watcher.close()
    mkdirSync(themesDir(), { recursive: true })
    for (const dir of [configDir(), themesDir()])
      try {
        watchers.push(watch(dir, soon))
      } catch {
        // a folder we can't watch just means changes show on the next start
      }
  }
  follow()
  // The window's first state comes from the same place.
  input.onAppearance(activeTheme() ? appearanceOf(activeTheme()!) : undefined)
  return { push }
}
