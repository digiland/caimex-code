import { contextBridge, ipcRenderer, webFrame } from "electron"

contextBridge.exposeInMainWorld("caimex", {
  platform: process.platform,
  connect: () => ipcRenderer.invoke("daemon:connect"),
  exists: (path: string) => ipcRenderer.invoke("fs:exists", path),
  pickFolder: () => ipcRenderer.invoke("dialog:folder"),
  openExternal: (url: string) => ipcRenderer.invoke("shell:open", url),
  reveal: (path: string) => ipcRenderer.invoke("shell:reveal", path),
  setZoom: (factor: number) => webFrame.setZoomFactor(factor),
  info: () => ipcRenderer.invoke("app:info"),
  update: {
    state: () => ipcRenderer.invoke("update:state"),
    check: () => ipcRenderer.invoke("update:check"),
    install: () => ipcRenderer.invoke("update:install"),
    onReady: (listener: (update: { version: string }) => void) => {
      const wrapped = (_event: unknown, update: { version: string }) => listener(update)
      ipcRenderer.on("update:ready", wrapped)
      return () => void ipcRenderer.removeListener("update:ready", wrapped)
    },
  },
  browser: {
    attach: (sessionID: string, directory: string) => ipcRenderer.invoke("browser:attach", sessionID, directory),
    detach: (sessionID: string) => ipcRenderer.invoke("browser:detach", sessionID),
    state: (sessionID: string) => ipcRenderer.invoke("browser:state", sessionID),
    open: (sessionID: string, url: string) => ipcRenderer.invoke("browser:open", sessionID, url),
    navigate: (sessionID: string, tabID: string, url: string) =>
      ipcRenderer.invoke("browser:navigate", sessionID, tabID, url),
    go: (sessionID: string, tabID: string, direction: "back" | "forward" | "reload") =>
      ipcRenderer.invoke("browser:go", sessionID, tabID, direction),
    focus: (sessionID: string, tabID: string) => ipcRenderer.invoke("browser:focus", sessionID, tabID),
    close: (sessionID: string, tabID: string) => ipcRenderer.invoke("browser:close", sessionID, tabID),
    // The page reports CSS pixels; native views are placed in window points, which differ
    // by the app's zoom setting.
    layout: (embed: string, rect: { x: number; y: number; width: number; height: number } | null) => {
      const zoom = webFrame.getZoomFactor()
      ipcRenderer.send(
        "browser:layout",
        embed,
        rect && { x: rect.x * zoom, y: rect.y * zoom, width: rect.width * zoom, height: rect.height * zoom },
      )
    },
    hideAll: () => ipcRenderer.send("browser:hide-all"),
    focusApp: () => ipcRenderer.send("browser:focus-app"),
    onEvent: (listener: (event: unknown) => void) => {
      const wrapped = (_event: unknown, payload: unknown) => listener(payload)
      ipcRenderer.on("browser:event", wrapped)
      return () => void ipcRenderer.removeListener("browser:event", wrapped)
    },
  },
  theme: {
    get: () => ipcRenderer.invoke("theme:get"),
    set: (theme: string) => ipcRenderer.invoke("theme:set", theme),
    onChange: (listener: (theme: string) => void) => {
      const wrapped = (_event: unknown, theme: string) => listener(theme)
      ipcRenderer.on("theme:changed", wrapped)
      return () => void ipcRenderer.removeListener("theme:changed", wrapped)
    },
  },
  themes: {
    get: () => ipcRenderer.invoke("themes:get"),
    use: (id: string | null) => ipcRenderer.invoke("themes:use", id),
    save: (theme: unknown) => ipcRenderer.invoke("themes:save", theme),
    remove: (id: string) => ipcRenderer.invoke("themes:remove", id),
    onChange: (listener: (state: unknown) => void) => {
      const wrapped = (_event: unknown, state: unknown) => listener(state)
      ipcRenderer.on("themes:changed", wrapped)
      return () => void ipcRenderer.removeListener("themes:changed", wrapped)
    },
  },
  dictation: {
    transcribe: (audio: string, exact?: boolean) => ipcRenderer.invoke("dictation:transcribe", audio, exact),
    done: (text: string, model?: string) => ipcRenderer.send("dictation:done", text, model),
    failed: (message: string) => ipcRenderer.send("dictation:failed", message),
    cancel: () => ipcRenderer.send("dictation:cancel"),
    toggle: (target?: "composer") => ipcRenderer.invoke("dictation:toggle", target),
    finish: () => ipcRenderer.invoke("dictation:finish"),
    remember: (text: string, raw: string, seconds: number, model?: string) =>
      ipcRenderer.invoke("dictation:remember", text, raw, seconds, model),
    replace: (text: string) => ipcRenderer.invoke("dictation:replace", text),
    settings: () => ipcRenderer.invoke("dictation:settings"),
    save: (next: unknown) => ipcRenderer.invoke("dictation:save", next),
    models: () => ipcRenderer.invoke("dictation:models"),
    history: () => ipcRenderer.invoke("dictation:history"),
    forget: (id: string) => ipcRenderer.invoke("dictation:forget", id),
    paste: (text: string) => ipcRenderer.invoke("dictation:paste", text),
    canPaste: () => ipcRenderer.invoke("dictation:canPaste"),
    askPaste: () => ipcRenderer.invoke("dictation:askPaste"),
    on: (channel: "start" | "finish" | "cancel" | "insert" | "history", listener: (value: unknown) => void) => {
      const wrapped = (_event: unknown, value: unknown) => listener(value)
      ipcRenderer.on(`dictation:${channel}`, wrapped)
      return () => void ipcRenderer.removeListener(`dictation:${channel}`, wrapped)
    },
  },
  serviceUpdate: {
    check: () => ipcRenderer.invoke("service-update:check"),
    run: () => ipcRenderer.invoke("service-update:run"),
  },
  schedules: {
    enabled: () => ipcRenderer.invoke("schedules:enabled"),
    enable: () => ipcRenderer.invoke("schedules:enable"),
  },
  tools: {
    get: () => ipcRenderer.invoke("tools:get"),
    set: (id: string, on: boolean) => ipcRenderer.invoke("tools:set", id, on),
  },
  permissions: {
    get: () => ipcRenderer.invoke("permissions:get"),
    open: (name: string) => ipcRenderer.invoke("permissions:open", name),
    ask: (name: string) => ipcRenderer.invoke("permissions:ask", name),
  },
  feedback: {
    session: (sessionID: string) => ipcRenderer.invoke("feedback:session", sessionID),
    all: () => ipcRenderer.invoke("feedback:all"),
    set: (input: unknown) => ipcRenderer.invoke("feedback:set", input),
    forget: (messageID: string) => ipcRenderer.invoke("feedback:forget", messageID),
  },
  secrets: {
    save: (name: string, value: string) => ipcRenderer.invoke("secrets:save", name, value),
    decline: (name: string) => ipcRenderer.invoke("secrets:decline", name),
  },
  avatars: {
    save: (input: { id: string; data: string; mime: string }) => ipcRenderer.invoke("avatars:save", input),
    remove: (id: string) => ipcRenderer.invoke("avatars:remove", id),
  },
  visual: {
    stage: (input: { html: string; vars: string; appearance: "light" | "dark" }) =>
      ipcRenderer.invoke("visual:stage", input),
  },
  places: {
    info: () => ipcRenderer.invoke("places:info"),
    newTask: (name: string) => ipcRenderer.invoke("places:newTask", name),
    gitInfo: (directory: string) => ipcRenderer.invoke("places:gitInfo", directory),
  },
  studio: {
    allow: (directory: string) => ipcRenderer.invoke("preview:allow", directory),
    saveImages: (input: unknown) => ipcRenderer.invoke("studio:saveImages", input),
    readImage: (path: string) => ipcRenderer.invoke("studio:readImage", path),
    imageCatalog: () => ipcRenderer.invoke("studio:imageCatalog"),
    allowImage: (path: string) => ipcRenderer.invoke("studio:allowImage", path),
    keepImage: (input: { directory: string; path: string }) => ipcRenderer.invoke("studio:keepImage", input),
    copyImage: (path: string) => ipcRenderer.invoke("studio:copyImage", path),
    saveImageAs: (path: string) => ipcRenderer.invoke("studio:saveImageAs", path),
    trashImage: (path: string) => ipcRenderer.invoke("studio:trashImage", path),
    export: (input: unknown) => ipcRenderer.invoke("studio:export", input),
    saveText: (input: unknown) => ipcRenderer.invoke("studio:saveText", input),
  },
  memory: {
    read: (directory?: string) => ipcRenderer.invoke("memory:read", directory),
    write: (store: string, entries: string[], directory?: string) =>
      ipcRenderer.invoke("memory:write", store, entries, directory),
    switch: (on: boolean) => ipcRenderer.invoke("memory:switch", on),
    learned: (sessionID: string) => ipcRenderer.invoke("memory:learned", sessionID),
    onChange: (listener: () => void) => {
      const wrapped = () => listener()
      ipcRenderer.on("memory:changed", wrapped)
      return () => void ipcRenderer.removeListener("memory:changed", wrapped)
    },
  },
  removeLearnedSkill: (path: string) => ipcRenderer.invoke("skills:removeLearned", path),
  agents: {
    list: () => ipcRenderer.invoke("agents:list"),
    save: (agent: unknown) => ipcRenderer.invoke("agents:save", agent),
    remove: (id: string) => ipcRenderer.invoke("agents:remove", id),
  },
  mcpConfig: {
    save: (name: string, config: unknown) => ipcRenderer.invoke("mcp:save", name, config),
    remove: (name: string) => ipcRenderer.invoke("mcp:remove", name),
  },
  notify: (input: { title: string; body: string; sessionID: string }) => ipcRenderer.send("notify", input),
  onOpenThread: (listener: (sessionID: string) => void) => {
    const wrapped = (_event: unknown, id: string) => listener(id)
    ipcRenderer.on("thread:open", wrapped)
    return () => void ipcRenderer.removeListener("thread:open", wrapped)
  },
})
