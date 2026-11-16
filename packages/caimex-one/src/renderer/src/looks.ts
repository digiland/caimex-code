import { createStore } from "solid-js/store"

// How the person's own agents look in this app: an emoji and a display name. The
// service only knows an agent's id, description and colour; this is the face on top.
type Look = { emoji?: string; name?: string }

function load(): Record<string, Look> {
  try {
    return JSON.parse(localStorage.getItem("one.looks") ?? "{}") as Record<string, Look>
  } catch {
    return {}
  }
}

const [looks, setLooksStore] = createStore<Record<string, Look>>(load())

export function setLook(id: string, look: Look) {
  setLooksStore(id, look)
  try {
    localStorage.setItem("one.looks", JSON.stringify(looks))
  } catch {
    // keeps working for this run
  }
}

export const lookOf = (id: string | undefined): Look => (id ? (looks[id] ?? {}) : {})

// "study-buddy" reads as "Study buddy".
export const nameFromID = (id: string) => {
  const words = id.replace(/-/g, " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}
