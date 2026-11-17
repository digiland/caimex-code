import { createSignal } from "solid-js"
import type { CustomTheme, Theme, ThemeState } from "./api"

// A custom theme on top of the Caimex one. Two colours are enough: the rest of the
// palette is mixed from the canvas and the accent the same way Caimex's own light and
// dark are built (surfaces a few steps off the canvas, text toward its opposite, the
// navy frame from the accent), and any single colour can still be set by hand.

const mix = (a: string, b: string, amount: number) => `color-mix(in oklab, ${a}, ${b} ${amount}%)`

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const appearanceOf = (theme: Pick<CustomTheme, "appearance" | "canvas">): "light" | "dark" =>
  theme.appearance ?? (theme.canvas && luminance(theme.canvas) > 0.22 ? "light" : "dark")

// Whatever reads best on the accent: white or near-black.
const onColor = (hex: string) => (luminance(hex) > 0.36 ? "#0b0d12" : "#ffffff")

export function themeVars(theme: CustomTheme): Record<string, string> {
  const dark = appearanceOf(theme) === "dark"
  const set = theme.colors ?? {}
  const canvas = theme.canvas ?? (dark ? "#0b0d12" : "#f5f8fe")
  const accent = theme.accent ?? (dark ? "#14e0a1" : "#072c88")
  const text = set.text ?? (dark ? "#eceff4" : "#10131a")
  const nav = set.nav ?? (dark ? mix(mix(canvas, "#000000", 28), accent, 10) : mix(accent, "#05070d", 52))
  const navText = set["nav-text"] ?? "#f2f4fa"
  const onPrimary = set["on-primary"] ?? onColor(accent)
  const codeBg = set["code-bg"] ?? (dark ? mix(canvas, "#000000", 32) : mix(accent, "#05070d", 70))
  const vars: Record<string, string> = {
    "color-scheme": dark ? "dark" : "light",
    "--ground": canvas,
    "--side": mix(canvas, text, 3),
    "--raised": mix(canvas, text, dark ? 6 : 2),
    "--hover": mix(canvas, text, 9),
    "--line": mix(canvas, text, 13),
    "--line-strong": mix(canvas, text, 22),
    "--text": text,
    "--muted": mix(text, canvas, 32),
    "--faint": mix(text, canvas, 50),
    "--primary": accent,
    "--on-primary": onPrimary,
    "--primary-hover": mix(accent, text, 16),
    "--focus": `color-mix(in srgb, ${accent} 55%, transparent)`,
    "--link": dark ? mix(accent, "#ffffff", 25) : accent,
    "--bubble": dark ? mix(canvas, accent, 20) : accent,
    "--on-bubble": dark ? text : onPrimary,
    "--nav": nav,
    "--nav-2": mix(nav, "#000000", 12),
    "--nav-text": navText,
    "--nav-muted": mix(navText, nav, 28),
    "--nav-faint": mix(navText, nav, 48),
    "--nav-hover": "rgba(255, 255, 255, 0.06)",
    "--nav-current": "rgba(255, 255, 255, 0.11)",
    "--nav-line": `color-mix(in srgb, ${navText} 16%, transparent)`,
    "--code-bg": codeBg,
    "--code-head": mix(codeBg, "#ffffff", 4),
    "--inline-bg": `color-mix(in srgb, ${accent} 14%, transparent)`,
    "--inline-ink": dark ? mix(accent, "#ffffff", 35) : mix(accent, "#000000", 20),
  }
  for (const [key, value] of Object.entries(set)) vars[`--${key}`] = value
  return vars
}

const STYLE = "custom-theme"
const CSS = "custom-theme-css"

function styleTag(id: string) {
  let tag = document.getElementById(id) as HTMLStyleElement | null
  if (!tag) {
    tag = document.createElement("style")
    tag.id = id
    document.head.append(tag)
  }
  // Always last, so a theme sits over the app's own styles.
  else document.head.append(tag)
  return tag
}

const [themeTick, setThemeTick] = createSignal(0)
/** Changes whenever the colours on screen do; visuals listen to re-colour themselves. */
export { themeTick }
const bump = () => setThemeTick((value) => value + 1)

export function applyTheme(theme: CustomTheme | null) {
  const vars = theme ? themeVars(theme) : undefined
  styleTag(STYLE).textContent = vars
    ? `html:root{${Object.entries(vars)
        .map(([key, value]) => `${key}:${value}`)
        .join(";")}}`
    : ""
  // The CSS was guarded in the main process (themes.ts) before it got here.
  styleTag(CSS).textContent = theme?.css ?? ""
  document.documentElement.dataset.theme = theme?.id ?? "caimex"
  requestAnimationFrame(markAppearance)
  bump()
}

// .light or .dark on <html>, for theme CSS that cares.
function markAppearance() {
  const dark = matchMedia("(prefers-color-scheme: dark)").matches
  document.documentElement.classList.toggle("dark", dark)
  document.documentElement.classList.toggle("light", !dark)
}

const [themes, setThemes] = createSignal<ThemeState>({ active: null, themes: [] })
export { themes }

/** Follows the theme files from start-up on. */
export async function followThemes() {
  markAppearance()
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    markAppearance()
    bump()
  })
  const take = (state: ThemeState) => {
    setThemes(state)
    applyTheme(state.active)
  }
  window.caimex.themes.onChange(take)
  try {
    take(await window.caimex.themes.get())
  } catch {
    // Caimex's own theme it is
  }
}

// Starting points for a new theme. Each is a canvas and an accent; the rest follows.
export const PRESETS: Omit<CustomTheme, "id">[] = [
  { name: "Midnight", canvas: "#0d1117", accent: "#58a6ff" },
  { name: "Tide", canvas: "#0b1d26", accent: "#2dd4bf" },
  { name: "Plum", canvas: "#17111f", accent: "#c084fc" },
  { name: "Ember", canvas: "#1a1210", accent: "#fb923c" },
  { name: "Paper", canvas: "#fbfaf7", accent: "#1d4ed8" },
  { name: "Meadow", canvas: "#f4f8f3", accent: "#15803d" },
  { name: "Blush", canvas: "#fdf6f7", accent: "#be185d" },
  { name: "Graphite", canvas: "#f3f4f6", accent: "#111827" },
]

// The colours a visual is given, resolved to plain values: a visual's frame can't see
// the app's variables, and mixes only make sense here.
const VISUAL_VARS: [string, string][] = [
  ["--background", "var(--ground)"],
  ["--foreground", "var(--text)"],
  ["--muted", "var(--muted)"],
  ["--border", "var(--line)"],
  ["--card", "var(--raised)"],
  ["--primary", "var(--primary)"],
  ["--primary-foreground", "var(--on-primary)"],
  ["--accent", "var(--mint)"],
  ["--chart-1", "var(--primary)"],
  ["--chart-2", "var(--mint)"],
  ["--chart-3", "var(--attention)"],
  ["--chart-4", "var(--link)"],
  ["--chart-5", "var(--run)"],
  ["--chart-6", "#a18cd1"],
]

export function visualVars() {
  const probe = document.createElement("span")
  probe.style.display = "none"
  document.body.append(probe)
  const resolved = VISUAL_VARS.map(([name, value]) => {
    probe.style.color = value
    return `${name}:${getComputedStyle(probe).color}`
  })
  probe.remove()
  return [
    ...resolved,
    "--radius:10px",
    `--font-sans:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif`,
    `--font-mono:"SF Mono",ui-monospace,Menlo,monospace`,
  ].join(";")
}

export const currentAppearance = (): "light" | "dark" =>
  matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"

// What the one-click appearance button walks: macOS, light, dark, and round again.
export const nextTheme = (theme: Theme): Theme => (theme === "light" ? "dark" : theme === "dark" ? "system" : "light")

/** Light, dark or match macOS. A custom theme decides the appearance itself (its canvas
 *  says whether it is light or dark), so choosing one here leaves that theme behind —
 *  otherwise the switch would look like it did nothing. The theme stays saved, and its
 *  card applies it again. */
export async function chooseAppearance(theme: Theme) {
  if (themes().active) await window.caimex.themes.use(null)
  await window.caimex.theme.set(theme)
}
