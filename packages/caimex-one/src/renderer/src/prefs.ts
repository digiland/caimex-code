import { createStore } from "solid-js/store"
import type { Access } from "./access"

// The person's preferences that only this app needs. Things the service owns (agents,
// memory, connections) live with the service so every client shares them.
export type Prefs = {
  // What sends a message: Return (and ⇧Return for a new line), or ⌘Return.
  sendWith: "enter" | "mod-enter"
  // Tell me when a thread finishes or needs me while the window is in the background.
  notify: boolean
  // How new chats start.
  defaultRole: string
  defaultAccess: Access
  // Show the model's thinking in the transcript.
  showThinking: boolean
  // What the sidebar calls you beside the sign-in. The Caimex key carries no name, so
  // this is the person's own.
  accountName: string
  // How much of the work a finished reply keeps on show: every step, only steps that
  // failed, or just the answer. While it works the steps show either way, except with
  // "answer", where one line says what it is doing.
  steps: "all" | "problems" | "answer"
  // The voice Talk mode reads replies in.
  voice: "alloy" | "ash" | "coral" | "echo" | "fable" | "nova" | "onyx" | "sage" | "shimmer"
  zoom: number
}

const DEFAULTS: Prefs = {
  sendWith: "enter",
  notify: true,
  defaultRole: "build",
  defaultAccess: "standard",
  showThinking: true,
  accountName: "",
  steps: "all",
  voice: "coral",
  zoom: 1,
}

function load(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem("one.prefs") ?? "{}") as Partial<Prefs>
    // The text size used to be kept on its own.
    const zoom = Number(localStorage.getItem("one.zoom") ?? "")
    return { ...DEFAULTS, ...(zoom ? { zoom } : {}), ...saved }
  } catch {
    return DEFAULTS
  }
}

const [prefs, setStore] = createStore<Prefs>(load())

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  setStore(key, value as never)
  try {
    localStorage.setItem("one.prefs", JSON.stringify(prefs))
  } catch {
    // keeps working for this run
  }
}

export { prefs }
