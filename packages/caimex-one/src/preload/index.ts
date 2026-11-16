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
