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
  theme: {
    get: () => ipcRenderer.invoke("theme:get"),
    set: (theme: string) => ipcRenderer.invoke("theme:set", theme),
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
  },
  studio: {
    allow: (directory: string) => ipcRenderer.invoke("preview:allow", directory),
    saveImages: (input: unknown) => ipcRenderer.invoke("studio:saveImages", input),
    readImage: (path: string) => ipcRenderer.invoke("studio:readImage", path),
    export: (input: unknown) => ipcRenderer.invoke("studio:export", input),
    saveText: (input: unknown) => ipcRenderer.invoke("studio:saveText", input),
  },
  memory: {
    read: () => ipcRenderer.invoke("memory:read"),
    write: (store: string, entries: string[]) => ipcRenderer.invoke("memory:write", store, entries),
    switch: (on: boolean) => ipcRenderer.invoke("memory:switch", on),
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
