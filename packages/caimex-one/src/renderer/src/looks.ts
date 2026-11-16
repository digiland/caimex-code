import { createStore } from "solid-js/store"

// How the person's own agents look in this app: a face and a display name. The service
// only knows an agent's id, description and colour; this is what goes on top. A face is
// a line icon, or a portrait made with an image model (kept as a file; `image` is its
// version, so a new one replaces the old everywhere at once). `emoji` is what faces
// were before icons and is read only to pick the nearest icon.
export type Look = { icon?: string; image?: string; name?: string; emoji?: string }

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
