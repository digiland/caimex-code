import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// Two tools that let an agent show rather than tell, both read by Caimex One:
//
// show_visual: a small self-contained web page (a chart, a table, a diagram, a mock-up)
// shown inline in the conversation where the answer is. The app renders it in a
// sandboxed frame with no network and its own colours pushed in; this side checks the
// page first, so the agent hears about a script that won't parse or a resource that
// will be blocked before the person sees a broken page.
//
// app_theme: the look of Caimex One itself, from two colours and optional CSS. Themes
// are files the app watches, so a change shows at once and the person can always go
// back to the Caimex theme from Settings. The app strips anything in the CSS that
// could reach the network, so a theme can't carry what's on screen anywhere.

type Spec = {
  description: string
  parameters: Record<string, unknown>
  execute: (input: any) => Promise<string>
}
const str = (value: unknown) => (typeof value === "string" ? value : undefined)

// ---------------------------------------------------------------------------
// show_visual

// Where a visual may load a library or a web font from. Everything else is blocked by
// the frame's content policy, so naming it here is just telling the agent the truth.
export const VISUAL_HOSTS = [
  "cdn.jsdelivr.net",
  "cdnjs.cloudflare.com",
  "unpkg.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]
const MAX_HTML = 400_000

const VISUAL_GUIDE = `Show a small self-contained web page inline in the conversation, above your reply: a chart, a comparison table, a timeline, a diagram, a calculator, a mock-up. Use it when a picture answers better than prose; keep explaining in text as usual.

How it is shown:
- In the conversation column (about 720px wide), on the app's own background. Do not paint a page background, an outer card or a border around everything; the frame is already a card.
- Its height follows the content (up to 1600px). Don't use vh units or fixed full-screen layouts.
- No network: fetch, XHR and WebSockets are blocked, and so are images from the web. Put the data in the page; inline images as data: URLs. Scripts and fonts may load from ${VISUAL_HOSTS.join(", ")} (Chart.js, D3, Mermaid, and so on).
- Light and dark both happen. Use these CSS variables, which the app sets to its current colours: --background, --foreground, --muted, --border, --card, --primary, --primary-foreground, --accent, --chart-1 … --chart-6, --radius, --font-sans, --font-mono. They update live when the person switches theme; read them with getComputedStyle if a chart library needs plain values, and listen for the "caimex-theme" event on window to redraw.
- Links open in the person's browser.

The page is checked before it is shown: scripts that don't parse, or resources from hosts that would be blocked, make this tool fail with what to fix.`

// The part of a page a person never sees but a browser runs.
const scriptsOf = (html: string) =>
  [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map((match) => ({
    attrs: match[1] ?? "",
    body: match[2] ?? "",
  }))

function externalHosts(html: string) {
  const urls = [
    // Links people click aren't loads; <link href> (stylesheets, icons) is.
    ...html.matchAll(/\b(?:src|srcset|action|poster|data)\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>,]+)/gi),
    ...html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>]+)/gi),
    ...html.matchAll(/url\(\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi),
    ...html.matchAll(/@import\s+(?:url\()?\s*["']((?:https?:)?\/\/[^"']+)/gi),
  ].map((match) => match[1])
  const hosts = new Set<string>()
  for (const url of urls) {
    try {
      hosts.add(new URL(url.startsWith("//") ? `https:${url}` : url).host)
    } catch {
      // not a URL after all
    }
  }
  return [...hosts]
}

export function checkVisual(html: string) {
  const problems: string[] = []
  const warnings: string[] = []
  if (!html.trim()) problems.push("The page is empty.")
  if (html.length > MAX_HTML)
    problems.push(`The page is ${Math.round(html.length / 1000)} kB; keep it under ${MAX_HTML / 1000} kB (smaller data, fewer inlined images).`)
  const blocked = externalHosts(html).filter((host) => !VISUAL_HOSTS.includes(host))
  if (blocked.length)
    problems.push(
      `It loads from ${blocked.join(", ")}, which the frame blocks. Inline that content, or load libraries from ${VISUAL_HOSTS.join(", ")}.`,
    )
  for (const [index, script] of scriptsOf(html).entries()) {
    if (/\bsrc\s*=/.test(script.attrs) || !script.body.trim()) continue
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(script.attrs)?.[1]?.toLowerCase()
    // JSON data blocks and templates aren't run.
    if (type && type !== "text/javascript" && type !== "module" && type !== "application/javascript") continue
    if (type === "module") continue
    try {
      new Function(script.body)
    } catch (error) {
      problems.push(`Script ${index + 1} doesn't parse: ${error instanceof Error ? error.message : String(error)}.`)
    }
  }
  if (/\b(fetch\s*\(|XMLHttpRequest|new\s+WebSocket|EventSource\s*\()/.test(html))
    warnings.push("It uses the network (fetch/XHR/WebSocket), which is blocked; the data must be in the page.")
  if (/\b\d+(\.\d+)?d?vh\b/.test(html)) warnings.push("It uses vh units; the frame's height follows the content, so they won't do what you expect.")
  if (/<(html|body)\b[^>]*style\s*=\s*["'][^"']*background/i.test(html) || /(^|[\s,}])(html|body)\s*\{[^}]*background\s*:/i.test(html))
    warnings.push("It paints a page background; the app's own background shows through when you don't.")
  return { problems, warnings }
}

const showVisual: Spec = {
  description: VISUAL_GUIDE,
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "A short name for it, shown above it and used when it is saved" },
      html: {
        type: "string",
        description: "The page: a full document or just the body's content, with its CSS and scripts inline",
      },
      height: {
        type: "number",
        description: "Starting height in pixels (120–1600) until the content reports its own; optional",
      },
    },
    required: ["title", "html"],
    additionalProperties: false,
  },
  execute: async (input) => {
    const html = str(input?.html) ?? ""
    const title = (str(input?.title) ?? "").trim() || "Visual"
    const { problems, warnings } = checkVisual(html)
    if (problems.length) throw new Error(`Not shown. Fix these and call show_visual again:\n- ${problems.join("\n- ")}`)
    return [
      `Shown inline in the conversation: "${title}". Don't repeat its contents in your reply; say what it shows and what matters about it.`,
      ...(warnings.length ? ["", "Worth fixing next time:", ...warnings.map((warning) => `- ${warning}`)] : []),
    ].join("\n")
  },
}

// ---------------------------------------------------------------------------
// app_theme

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
export const themesDir = () => join(configDir(), "themes")
// {"active": "<id>"} or {"active": null} for the Caimex theme.
export const activeThemeFile = () => join(configDir(), "one-theme.json")

const THEME_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const HEX = /^#[0-9a-fA-F]{6}$/
// The colours a theme may set one by one. Anything not given is worked out from canvas
// and accent.
export const THEME_COLORS = [
  "side",
  "raised",
  "hover",
  "line",
  "text",
  "muted",
  "faint",
  "primary",
  "on-primary",
  "attention",
  "bubble",
  "on-bubble",
  "nav",
  "nav-text",
  "code-bg",
  "read",
  "write",
  "run",
  "net",
]

// Stable places to aim custom CSS at. The app keeps these attributes where they are.
export const THEME_HOOKS: [string, string][] = [
  ["[data-ui=app]", "the whole window"],
  ["[data-ui=sidebar]", "the navy column on the left"],
  ["[data-ui=tabs]", "Chat / Code / Agents switch at the top of the sidebar"],
  ["[data-ui=thread-list]", "the list of threads or agents"],
  ["[data-ui=thread-row]", "one thread in that list"],
  ["[data-ui=main]", "everything right of the sidebar"],
  ["[data-ui=thread-header]", "the bar above a conversation"],
  ["[data-ui=transcript]", "the conversation"],
  ["[data-ui=user-message]", "a message the person sent (the bubble)"],
  ["[data-ui=reply]", "one reply, text and steps"],
  ["[data-ui=work]", "a run of tool steps in a reply"],
  ["[data-ui=tool-line]", "one tool step"],
  ["[data-ui=visual]", "a visual shown inline"],
  ["[data-ui=composer]", "where the person types"],
  ["[data-ui=send]", "the send button"],
  ["[data-ui=home]", "the start page of Chat or Code"],
  ["[data-ui=panel]", "the side panel (Made, changes, files)"],
  ["[data-ui=agent-profile]", "an agent's profile on the Agents page"],
  [".prose", "Markdown in replies (h1–h3, p, ul, table, blockquote, code)"],
  [".dark / .light on <html>", "which appearance is showing"],
]

type Theme = {
  name: string
  appearance?: "light" | "dark"
  canvas?: string
  accent?: string
  colors?: Record<string, string>
  css?: string
}

function readThemes() {
  if (!existsSync(themesDir())) return []
  return readdirSync(themesDir())
    .filter((file) => file.endsWith(".json"))
    .flatMap((file) => {
      try {
        return [{ id: file.slice(0, -5), ...(JSON.parse(readFileSync(join(themesDir(), file), "utf8")) as Theme) }]
      } catch {
        return []
      }
    })
}
function activeTheme(): string | null {
  try {
    const value = (JSON.parse(readFileSync(activeThemeFile(), "utf8")) as { active?: unknown }).active
    return typeof value === "string" ? value : null
  } catch {
    return null
  }
}
function setActive(id: string | null) {
  mkdirSync(configDir(), { recursive: true })
  writeFileSync(activeThemeFile(), JSON.stringify({ active: id }))
}

function validTheme(input: any): Theme {
  const name = (str(input?.name) ?? "").trim()
  if (!name) throw new Error("A theme needs a name.")
  const theme: Theme = { name: name.slice(0, 60) }
  if (input?.appearance !== undefined) {
    if (input.appearance !== "light" && input.appearance !== "dark") throw new Error('appearance is "light" or "dark".')
    theme.appearance = input.appearance
  }
  for (const key of ["canvas", "accent"] as const) {
    const value = str(input?.[key])
    if (value === undefined) continue
    if (!HEX.test(value)) throw new Error(`${key} must be a colour like #1a1b26.`)
    theme[key] = value.toLowerCase()
  }
  if (input?.colors && typeof input.colors === "object") {
    const colors: Record<string, string> = {}
    for (const [key, value] of Object.entries(input.colors as Record<string, unknown>)) {
      if (!THEME_COLORS.includes(key)) throw new Error(`"${key}" isn't a colour a theme can set. These are: ${THEME_COLORS.join(", ")}.`)
      if (typeof value !== "string" || !HEX.test(value)) throw new Error(`colors.${key} must be a colour like #292e42.`)
      colors[key] = value.toLowerCase()
    }
    if (Object.keys(colors).length) theme.colors = colors
  }
  const css = str(input?.css)
  if (css !== undefined) {
    if (css.length > 50_000) throw new Error("css is limited to 50,000 characters.")
    if (/@import|url\(\s*["']?(?!data:|#)|image-set\(|\bsrc\(|\\/.test(css))
      throw new Error(
        "css can't load anything: no @import, no url() other than data: URLs, no image-set(), no backslash escapes. Inline images as data: URLs.",
      )
    theme.css = css
  }
  if (!theme.canvas && !theme.accent && !theme.colors && !theme.css) throw new Error("Give at least canvas, accent, colors or css.")
  return theme
}

const THEME_GUIDE = `Read or change how Caimex One looks: its colours and, optionally, its layout through CSS. Only use it when the person asks for a different look.

- action "read": the themes there are, which one is on, the colours a theme can set and the selectors custom CSS can rely on. Call it first.
- action "set": save a theme and switch to it at once. canvas (the main background) and accent (buttons, links, focus) are enough; everything else is worked out from them, and colors overrides any of: ${THEME_COLORS.join(", ")}. appearance says whether it's a light or dark theme (worked out from canvas if left out). css is applied after the app's own styles, up to 50,000 characters, and may not load anything (no @import or remote url()).
- action "clear": back to the Caimex theme.

The person can always go back from Settings → Appearance, so don't ask before switching; tell them what you changed and how to go back.`

const appTheme: Spec = {
  description: THEME_GUIDE,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["read", "set", "clear"] },
      id: { type: "string", description: 'For "set": a kebab-case id, e.g. "tokyo-night". The same id updates that theme.' },
      name: { type: "string" },
      appearance: { type: "string", enum: ["light", "dark"] },
      canvas: { type: "string", description: "Main background, #rrggbb" },
      accent: { type: "string", description: "Primary colour, #rrggbb" },
      colors: { type: "object", additionalProperties: { type: "string" } },
      css: { type: "string" },
    },
    required: ["action"],
    additionalProperties: false,
  },
  execute: async (input) => {
    const action = str(input?.action)
    if (action === "read") {
      const themes = readThemes()
      return [
        `Theme on now: ${activeTheme() ?? "caimex (the built-in Caimex theme)"}`,
        "",
        "Saved themes:",
        ...(themes.length
          ? themes.map((theme) => `- ${theme.id}: ${JSON.stringify({ ...theme, id: undefined })}`)
          : ["- none yet"]),
        "",
        `Colours a theme can set: canvas, accent, and in colors: ${THEME_COLORS.join(", ")}.`,
        "",
        "Selectors custom CSS can rely on:",
        ...THEME_HOOKS.map(([selector, what]) => `- ${selector}: ${what}`),
        "",
        "Also available inside css: the app's CSS variables (--ground, --side, --raised, --text, --muted, --primary, --line, --radius, --ui, --mono) set from the theme.",
      ].join("\n")
    }
    if (action === "clear") {
      setActive(null)
      return "Switched back to the Caimex theme."
    }
    if (action === "set") {
      const id = (str(input?.id) ?? "").trim()
      if (!THEME_ID.test(id)) throw new Error('id must be lowercase words joined by hyphens, like "tokyo-night".')
      if (id === "caimex") throw new Error('"caimex" is the built-in theme; pick another id.')
      const theme = validTheme(input)
      mkdirSync(themesDir(), { recursive: true })
      const path = join(themesDir(), `${id}.json`)
      const existed = existsSync(path)
      writeFileSync(path, `${JSON.stringify(theme, null, 2)}\n`)
      setActive(id)
      return `${existed ? "Updated" : "Saved"} the theme "${theme.name}" and switched Caimex One to it. The person can go back under Settings → Appearance.`
    }
    throw new Error('action is "read", "set" or "clear".')
  },
}

/** A theme removed at the person's request. */
export function removeTheme(id: string) {
  if (!THEME_ID.test(id)) return
  rmSync(join(themesDir(), `${id}.json`), { force: true })
  if (activeTheme() === id) setActive(null)
}

export const visualTools = { show_visual: showVisual, app_theme: appTheme }
