import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { createHash } from "node:crypto"
import { BrowserWindow, ipcMain, net, protocol } from "electron"

// What the app does with the files a thread makes: shows them (designs, images,
// documents) in a sandboxed preview, saves generated images beside the work, exports
// a design to PNG or PDF with the browser engine Electron already carries, and keeps
// the memory files the work plugin writes.

export const PREVIEW = "preview"

// Only folders a thread works in are ever served, and only once the window has asked
// for that folder; anything else is a 404.
const allowed = new Set<string>()
const inside = (path: string, root: string) => {
  const rel = relative(root, path)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}
const servable = (path: string) => [...allowed].some((root) => inside(path, root))

// Registered before the app is ready (see index.ts).
export const previewScheme = {
  scheme: PREVIEW,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
}

// preview://file/<absolute path>. A design's relative links (its images, its CSS) resolve
// against its own folder, so a multi-file design works as written.
export function servePreview() {
  protocol.handle(PREVIEW, async (request) => {
    const url = new URL(request.url)
    if (url.host === "visual") return serveVisual(url.pathname.slice(1))
    if (url.host === "avatar") return serveAvatar(decodeURIComponent(url.pathname.slice(1)))
    const path = normalize(decodeURIComponent(url.pathname))
    if (
      url.host !== "file" ||
      !isAbsolute(path) ||
      !servable(path) ||
      !existsSync(path) ||
      statSync(path).isDirectory()
    )
      return new Response("Not found", { status: 404 })
    const response = await net.fetch(pathToFileURL(path).toString())
    const headers = new Headers(response.headers)
    headers.set("content-type", TYPES[extname(path).toLowerCase()] ?? "application/octet-stream")
    // A design may pull fonts and pictures from the web, but it can't phone home with
    // forms or open windows; the iframe's sandbox keeps it away from the app itself.
    headers.set("cache-control", "no-store")
    return new Response(response.body, { status: response.status, headers })
  })
}

// ---------------------------------------------------------------------------
// Visuals: the small pages an agent shows inline with show_visual. The window hands one
// over (its HTML and the colours to start in) and gets back a preview://visual/<key>
// address. The page gets a content policy of its own: inline scripts and a few library
// CDNs, no network, no forms; its frame's sandbox keeps it off the app's origin.

const VISUAL_HOSTS = "https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com"
const VISUAL_POLICY = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${VISUAL_HOSTS}`,
  `style-src 'unsafe-inline' https://fonts.googleapis.com ${VISUAL_HOSTS}`,
  "font-src data: https://fonts.gstatic.com",
  "img-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ")

// What every visual starts with: the colours, a size report for the frame's height,
// links handed to the app, and live theme changes.
const visualHead = (vars: string, appearance: string) => `<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<style id="caimex-theme">:root{${vars}}</style>
<style>:root{color-scheme:${appearance}}html,body{margin:0;padding:0;background:transparent;color:var(--foreground);font:14px/1.5 var(--font-sans);-webkit-font-smoothing:antialiased}body{padding:2px}*{box-sizing:border-box}a{color:var(--primary)}</style>
<script>(()=>{const post=(m)=>parent.postMessage(Object.assign({caimexVisual:true},m),"*");let last=0;const size=()=>{const h=Math.ceil(document.documentElement.getBoundingClientRect().height);if(h!==last){last=h;post({type:"size",height:h})}};addEventListener("load",size);new ResizeObserver(size).observe(document.documentElement);addEventListener("message",(e)=>{if(e.source!==parent||!e.data||e.data.caimexTheme!==true)return;document.getElementById("caimex-theme").textContent=":root{"+e.data.vars+"}";document.documentElement.className=e.data.appearance;document.documentElement.style.colorScheme=e.data.appearance;dispatchEvent(new CustomEvent("caimex-theme",{detail:e.data.appearance}))});addEventListener("click",(e)=>{if(!e.isTrusted)return;const a=e.target.closest&&e.target.closest("a[href]");if(!a)return;e.preventDefault();if(/^https?:/.test(a.href))post({type:"link",href:a.href})},true);addEventListener("keydown",(e)=>{if(e.metaKey||e.ctrlKey)post({type:"key",key:e.key,shift:e.shiftKey})})})()</script>`

function visualDocument(html: string, vars: string, appearance: string) {
  const head = visualHead(vars, appearance)
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (tag) => `${tag}${head}`).replace(/<html\b/i, `<html class="${appearance}"`)
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (tag) => `${tag}<head>${head}</head>`)
  return `<!doctype html><html class="${appearance}"><head>${head}</head><body>${html}</body></html>`
}

// Kept for this run only; a thread re-stages its visuals when it is opened again.
const visuals = new Map<string, string>()
const MAX_VISUALS = 200

function serveVisual(key: string) {
  const page = visuals.get(key)
  if (!page) return new Response("Not found", { status: 404 })
  return new Response(page, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": VISUAL_POLICY,
      "cache-control": "no-store",
    },
  })
}

export function stageVisual(input: unknown) {
  const { html, vars, appearance } = (input ?? {}) as { html?: unknown; vars?: unknown; appearance?: unknown }
  if (typeof html !== "string" || html.length > 400_000) throw new Error("Bad visual")
  const look = appearance === "light" ? "light" : "dark"
  // Only "name: value;" pairs of custom properties get into the style block.
  const safeVars = typeof vars === "string" ? vars.replace(/[<>{}]/g, "") : ""
  const page = visualDocument(html, safeVars, look)
  const key = createHash("sha256").update(page).digest("hex").slice(0, 32)
  visuals.delete(key)
  visuals.set(key, page)
  while (visuals.size > MAX_VISUALS) visuals.delete(visuals.keys().next().value!)
  return `${PREVIEW}://visual/${key}`
}

// ---------------------------------------------------------------------------
// Agent portraits, made with an image model in the agent editor. Kept beside the
// service's config (one file per agent) so they belong to the person, not this window.

const avatarsDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex", "avatars")
const AGENT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const AVATAR_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" }
const avatarFile = (id: string) =>
  Object.keys(AVATAR_TYPES)
    .map((extension) => join(avatarsDir(), `${id}.${extension}`))
    .find((path) => existsSync(path))

function serveAvatar(id: string) {
  const path = AGENT_ID.test(id) ? avatarFile(id) : undefined
  if (!path) return new Response("Not found", { status: 404 })
  return new Response(readFileSync(path), {
    headers: { "content-type": AVATAR_TYPES[extname(path).slice(1)], "cache-control": "no-store" },
  })
}

function removeAvatar(id: string) {
  for (const extension of Object.keys(AVATAR_TYPES)) rmSync(join(avatarsDir(), `${id}.${extension}`), { force: true })
}

export const previewURL = (path: string) => `${PREVIEW}://file${encodeURI(path)}`

const memoryDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex", "memory")
const MEMORY = ["user", "notes"] as const

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "image"

export function registerStudio() {
  ipcMain.handle("visual:stage", (_event, input: unknown) => stageVisual(input))
  // Returns the portrait's version, which the window keeps to show the new one.
  ipcMain.handle("avatars:save", (_event, input: unknown) => {
    const { id, data, mime } = (input ?? {}) as { id?: unknown; data?: unknown; mime?: unknown }
    if (typeof id !== "string" || !AGENT_ID.test(id)) throw new Error("Bad agent id")
    if (typeof data !== "string" || data.length > 20 * 1024 * 1024) throw new Error("Bad image")
    const extension = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png"
    mkdirSync(avatarsDir(), { recursive: true })
    removeAvatar(id)
    writeFileSync(join(avatarsDir(), `${id}.${extension}`), Buffer.from(data, "base64"))
    return String(Date.now())
  })
  ipcMain.handle("avatars:remove", (_event, id: unknown) => {
    if (typeof id === "string" && AGENT_ID.test(id)) removeAvatar(id)
  })
  ipcMain.handle("preview:allow", (_event, directory: unknown) => {
    if (typeof directory !== "string" || !isAbsolute(directory) || !existsSync(directory)) return false
    allowed.add(resolve(directory))
    return true
  })

  // Generated images land in the thread's own folder, under images/, named for what
  // they show. Returns where each one went.
  ipcMain.handle("studio:saveImages", (_event, input: unknown) => {
    const { directory, prompt, images } = (input ?? {}) as {
      directory?: unknown
      prompt?: unknown
      images?: { data?: unknown; mime?: unknown }[]
    }
    if (typeof directory !== "string" || !isAbsolute(directory) || !existsSync(directory)) throw new Error("No folder")
    if (!Array.isArray(images)) throw new Error("No images")
    const folder = join(directory, "images")
    mkdirSync(folder, { recursive: true })
    allowed.add(resolve(directory))
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)
    return images.map((image, index) => {
      if (typeof image.data !== "string") throw new Error("Bad image")
      const extension = image.mime === "image/jpeg" ? "jpg" : image.mime === "image/webp" ? "webp" : "png"
      const name = `${stamp}-${slug(typeof prompt === "string" ? prompt : "image")}${images.length > 1 ? `-${index + 1}` : ""}.${extension}`
      const path = join(folder, name)
      writeFileSync(path, Buffer.from(image.data, "base64"))
      return path
    })
  })

  // A text file the app writes beside the thread's work (a call transcript).
  ipcMain.handle("studio:saveText", (_event, input: unknown) => {
    const { directory, name, text } = (input ?? {}) as { directory?: unknown; name?: unknown; text?: unknown }
    if (typeof directory !== "string" || !isAbsolute(directory) || !existsSync(directory)) throw new Error("No folder")
    if (typeof name !== "string" || !/^[\w-]+(\/[\w.-]+)?\.(md|html)$/.test(name) || typeof text !== "string")
      throw new Error("Bad file")
    const path = join(directory, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    allowed.add(resolve(directory))
    return path
  })

  // An image on disk as base64, to send back to the image model as a reference.
  ipcMain.handle("studio:readImage", (_event, path: unknown) => {
    if (typeof path !== "string" || !servable(path) || !existsSync(path)) throw new Error("Not available")
    if (statSync(path).size > 20 * 1024 * 1024) throw new Error("That image is too large to edit")
    const extension = extname(path).toLowerCase()
    const mime =
      extension === ".jpg" || extension === ".jpeg" ? "image/jpeg" : extension === ".webp" ? "image/webp" : "image/png"
    return { data: readFileSync(path).toString("base64"), mime, name: basename(path) }
  })

  // A design to PNG or PDF, rendered off-screen at its own size.
  ipcMain.handle("studio:export", async (_event, input: unknown) => {
    const { path, format, width, height } = (input ?? {}) as {
      path?: unknown
      format?: unknown
      width?: unknown
      height?: unknown
    }
    if (typeof path !== "string" || !servable(path) || !existsSync(path)) throw new Error("Not available")
    if (format !== "png" && format !== "pdf") throw new Error("Unknown format")
    const w = typeof width === "number" && width > 0 ? Math.min(Math.round(width), 4000) : 1280
    const h = typeof height === "number" && height > 0 ? Math.min(Math.round(height), 6000) : 800
    const view = new BrowserWindow({
      show: false,
      width: w,
      height: h,
      useContentSize: true,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    try {
      await view.loadURL(previewURL(path))
      // Fonts and pictures from the web settle a moment after load.
      await new Promise((done) => setTimeout(done, 900))
      const target = join(dirname(path), `${basename(path, extname(path))}.${format}`)
      if (format === "pdf") {
        const pdf = await view.webContents.printToPDF({
          printBackground: true,
          preferCSSPageSize: true,
          pageSize: { width: w / 96, height: h / 96 },
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
        })
        writeFileSync(target, pdf)
      } else {
        const full = (await view.webContents.executeJavaScript(
          "({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })",
        )) as { w: number; h: number }
        view.setContentSize(Math.min(Math.max(w, full.w), 4000), Math.min(Math.max(h, full.h), 6000))
        await new Promise((done) => setTimeout(done, 200))
        const image = await view.webContents.capturePage()
        writeFileSync(target, image.toPNG())
      }
      return target
    } finally {
      view.destroy()
    }
  })

  ipcMain.handle("memory:read", () => ({
    on: !existsSync(join(memoryDir(), "off")),
    stores: Object.fromEntries(
      MEMORY.map((store) => {
        const file = join(memoryDir(), `${store}.md`)
        const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : []
        return [store, lines.filter((line) => line.startsWith("- ")).map((line) => line.slice(2).trim())]
      }),
    ),
  }))
  ipcMain.handle("memory:write", (_event, store: unknown, entries: unknown) => {
    if (!MEMORY.includes(store as (typeof MEMORY)[number]) || !Array.isArray(entries)) throw new Error("Bad memory")
    const title =
      store === "user"
        ? "About the person you work with"
        : "Your own notes about their setup and how they like things done"
    const clean = entries
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.replace(/\s+/g, " ").trim())
      .filter(Boolean)
    mkdirSync(memoryDir(), { recursive: true })
    writeFileSync(join(memoryDir(), `${store}.md`), `# ${title}\n\n${clean.map((entry) => `- ${entry}`).join("\n")}\n`)
  })
  ipcMain.handle("memory:switch", (_event, on: unknown) => {
    mkdirSync(memoryDir(), { recursive: true })
    const off = join(memoryDir(), "off")
    if (on) rmSync(off, { force: true })
    else writeFileSync(off, "Memory is switched off. Delete this file to switch it on again.\n")
  })

  // A skill the agent wrote for itself, removed at the person's request. Only learned
  // skills (a folder the plugin writes to) can go; shipped ones stay.
  ipcMain.handle("skills:removeLearned", (_event, path: unknown) => {
    const root = join(process.env.CAIMEX_WORK_ROOT || join(homedir(), "Caimex Work"), ".skills")
    if (typeof path !== "string" || !inside(resolve(path), root) || extname(path) !== ".md")
      throw new Error("Not a learned skill")
    rmSync(path, { force: true })
  })
}
