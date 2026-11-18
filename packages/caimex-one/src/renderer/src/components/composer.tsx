import { createEffect, createSignal, For, on, onCleanup, onMount, Show, type JSX } from "solid-js"
import type { Attachment } from "../conversations"
import { prefs } from "../prefs"
import { Icon } from "../icons"
import { chime, Dictation, micDenied } from "../dictation"
import { keys } from "../keys"

export type Suggestion = { label: string; detail?: string; insert: string }
export type Suggest = (kind: "mention" | "command", query: string) => Promise<Suggestion[]>

const MAX_IMAGE_BYTES = 8 * 1024 * 1024

function readImage(file: File) {
  return new Promise<Attachment | undefined>((resolve) => {
    if (!file.type.startsWith("image/") || file.size > MAX_IMAGE_BYTES) return resolve(undefined)
    const reader = new FileReader()
    reader.onload = () => resolve({ uri: String(reader.result), name: file.name || "image" })
    reader.onerror = () => resolve(undefined)
    reader.readAsDataURL(file)
  })
}

// What was sent, newest last, for ↑ in an empty box; and drafts set aside with ⌘S.
// Both are this app's own and shared by every thread, the way a shell's history is.
function stored(key: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}
function store(key: string, list: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list))
  } catch {
    // keeps working for this run
  }
}
const SENT = "one.sent"
const STASH = "one.stash"

// The one place a person types. It is the same control on the start page and inside a
// thread; the chips passed in below the text are what differ.
export function Composer(props: {
  // Changing this swaps the draft: each thread keeps its own.
  draftKey: string
  busy: boolean
  placeholder: string
  suggest?: Suggest
  chips: JSX.Element
  autofocus?: boolean
  // False for a second composer on screen (a side chat): typing elsewhere goes to the main one.
  grab?: boolean
  // Text placed in the box from outside (a starter, a retry).
  seed?: { text: string; at: number; append?: boolean }
  // `later` is true for Cmd/Ctrl+Return: while the thread is working, hold the message
  // until it has finished instead of having it read at the next step.
  onSend: (text: string, files: Attachment[], later: boolean) => void | Promise<void>
  onStop: () => void
}) {
  const drafts = new Map<string, string>()
  const [text, setText] = createSignal("")
  const [files, setFiles] = createSignal<Attachment[]>([])
  const [suggestions, setSuggestions] = createSignal<Suggestion[]>([])
  const [cursor, setCursor] = createSignal(0)
  const [dragging, setDragging] = createSignal(false)
  let area!: HTMLTextAreaElement
  let picker!: HTMLInputElement
  let token: { start: number; end: number } | undefined
  let asked = 0
  // While ↑/↓ walk the history: where in it, and what was in the box before.
  let recalling = -1
  let before = ""
  const [note, setNote] = createSignal<string>()

  // Dictation from the mic: hold it and talk, or tap it to start and tap again to stop.
  // The words go in where the cursor was.
  const [dictating, setDictating] = createSignal<"off" | "listening" | "finishing">("off")
  const [heard, setHeard] = createSignal("")
  const [micLevel, setMicLevel] = createSignal(0)
  let dictation: Dictation | undefined
  let pressedAt = 0
  let caret: [number, number] = [0, 0]
  async function startDictating() {
    caret = [area.selectionStart ?? text().length, area.selectionEnd ?? text().length]
    setHeard("")
    const next = new Dictation({ onText: (words) => setHeard(words), onLevel: setMicLevel })
    dictation = next
    setDictating("listening")
    try {
      await next.start()
      chime(true)
    } catch (error) {
      dictation = undefined
      setDictating("off")
      const denied = error instanceof DOMException && error.name === "NotAllowedError"
      say(denied ? micDenied : error instanceof Error ? error.message : String(error))
    }
  }
  async function stopDictating() {
    const current = dictation
    if (!current || dictating() !== "listening") return
    setDictating("finishing")
    chime(false)
    try {
      const result = await current.finish()
      const words = (await window.caimex.dictation.replace(result.text)).trim()
      if (words) {
        const value = text()
        const before = value.slice(0, caret[0])
        const after = value.slice(caret[1])
        const lead = before && !/\s$/.test(before) ? " " : ""
        const trail = after && !/^\s/.test(after) ? " " : ""
        put(before + lead + words + trail + after)
        const at = (before + lead + words).length
        queueMicrotask(() => {
          area.focus()
          area.setSelectionRange(at, at)
        })
        void window.caimex.dictation.remember(words, result.text, Math.round(result.seconds), result.model)
      } else say("Didn't catch anything. Try again a little closer to the mic.")
    } catch (error) {
      say(error instanceof Error ? error.message : String(error))
    } finally {
      dictation = undefined
      setDictating("off")
      setHeard("")
    }
  }
  onCleanup(() => dictation?.cancel())
  // ⌥Space, in Caimex One: hold it and talk, or press it to start and again to finish.
  // Only the main message box listens (a side chat's leaves it be).
  onMount(() => {
    if (props.grab === false) return
    let downAt = 0
    const isShortcut = (event: KeyboardEvent) =>
      event.code === "Space" && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
    const onDown = (event: KeyboardEvent) => {
      if (!isShortcut(event)) return
      // On macOS ⌥Space types a non-breaking space; this is the shortcut instead.
      event.preventDefault()
      if (event.repeat) return
      if (dictating() === "off") {
        downAt = Date.now()
        void startDictating()
      } else if (dictating() === "listening") void stopDictating()
    }
    const onUp = (event: KeyboardEvent) => {
      if (event.code !== "Space" || dictating() !== "listening" || !downAt) return
      // Held rather than pressed: letting go is finishing.
      if (Date.now() - downAt > 450) void stopDictating()
      downAt = 0
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !dictation) return
      event.stopPropagation()
      dictation.cancel()
      dictation = undefined
      setDictating("off")
      setHeard("")
    }
    window.addEventListener("keydown", onDown, true)
    window.addEventListener("keyup", onUp, true)
    window.addEventListener("keydown", onEscape, true)
    onCleanup(() => {
      window.removeEventListener("keydown", onDown, true)
      window.removeEventListener("keyup", onUp, true)
      window.removeEventListener("keydown", onEscape, true)
    })
  })
  // A dictation started with the global shortcut while this window was in front comes
  // here rather than being pasted (main/dictation.ts).
  onMount(() => {
    if (props.grab === false) return
    const off = window.caimex.dictation.on("insert", (value) => {
      if (typeof value !== "string" || !value) return
      caret = [area.selectionStart ?? text().length, area.selectionEnd ?? text().length]
      const current = text()
      const before = current.slice(0, caret[0])
      put(before + (before && !/\s$/.test(before) ? " " : "") + value + current.slice(caret[1]))
      area.focus()
    })
    onCleanup(off)
  })
  let noteTimer: ReturnType<typeof setTimeout> | undefined
  const say = (text: string) => {
    setNote(text)
    clearTimeout(noteTimer)
    noteTimer = setTimeout(() => setNote(undefined), 2600)
  }
  onCleanup(() => clearTimeout(noteTimer))

  function recall(step: 1 | -1) {
    const sent = stored(SENT)
    if (!sent.length) return false
    if (recalling === -1) {
      if (step === 1) return false
      before = text()
      recalling = sent.length
    }
    const next = recalling + step
    if (next < 0) return true
    if (next >= sent.length) {
      recalling = -1
      put(before)
      return true
    }
    recalling = next
    put(sent[next])
    queueMicrotask(() => area.setSelectionRange(area.value.length, area.value.length))
    return true
  }

  // ⌘S: set the draft aside, or, with an empty box, bring the last one back.
  function stash() {
    const list = stored(STASH)
    const value = text()
    if (value.trim()) {
      store(STASH, [...list, value].slice(-10))
      put("")
      say(`Set aside. ${keys("⌘S")} in an empty box brings it back${list.length ? ` (${list.length + 1} waiting)` : ""}.`)
      return
    }
    const last = list.at(-1)
    if (!last) return say(keys("Nothing set aside. ⌘S with text in the box keeps it for later."))
    store(STASH, list.slice(0, -1))
    put(last)
    say(list.length > 1 ? `Brought back. ${list.length - 1} more set aside.` : "Brought back.")
  }

  const resize = () => {
    area.style.height = "auto"
    area.style.height = Math.min(area.scrollHeight, 260) + "px"
  }
  const put = (value: string) => {
    setText(value)
    queueMicrotask(resize)
  }

  createEffect(
    on(
      () => props.draftKey,
      (key, previous) => {
        if (previous !== undefined) drafts.set(previous, text())
        put(drafts.get(key) ?? "")
        setFiles([])
        setSuggestions([])
        if (props.autofocus !== false) queueMicrotask(() => area.focus())
      },
    ),
  )
  createEffect(
    on(
      () => props.seed?.at,
      () => {
        if (!props.seed) return
        const current = text().trimEnd()
        put(props.seed.append && current ? `${current}\n\n${props.seed.text}` : props.seed.text)
        area.focus()
        queueMicrotask(() => area.setSelectionRange(area.value.length, area.value.length))
      },
      { defer: true },
    ),
  )

  // Typing anywhere lands in the box, the way a chat should behave.
  onMount(() => {
    if (props.grab === false) return
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1) return
      const target = event.target as HTMLElement
      if (target.closest("input, textarea, [contenteditable], .popover, .dialog")) return
      area.focus()
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  // "@que" finds files and "/co" finds commands, at the caret.
  async function lookup() {
    if (!props.suggest) return
    const before = area.value.slice(0, area.selectionStart)
    const mention = /(^|\s)@([^\s@]*)$/.exec(before)
    const command = /^\/([\w-]*)$/.exec(before)
    if (!mention && !command) {
      token = undefined
      return void setSuggestions([])
    }
    const query = mention ? mention[2] : command![1]
    token = { start: before.length - query.length - 1, end: before.length }
    const mine = ++asked
    const found = await props.suggest(mention ? "mention" : "command", query).catch(() => [])
    if (mine !== asked) return
    setSuggestions(found.slice(0, 8))
    setCursor(0)
  }

  function accept(suggestion: Suggestion | undefined) {
    if (!suggestion || !token) return
    const value = area.value
    const next = value.slice(0, token.start) + suggestion.insert + " " + value.slice(token.end)
    const caret = token.start + suggestion.insert.length + 1
    put(next)
    setSuggestions([])
    queueMicrotask(() => {
      area.focus()
      area.setSelectionRange(caret, caret)
    })
  }

  async function add(list: Iterable<File>) {
    const read = await Promise.all([...list].map(readImage))
    setFiles([...files(), ...read.filter((item): item is Attachment => !!item)].slice(0, 6))
  }

  function send(later = false) {
    const value = text().trim()
    if (!value && files().length === 0) return
    const sending = files()
    put("")
    setFiles([])
    setSuggestions([])
    drafts.delete(props.draftKey)
    recalling = -1
    if (value) {
      const sent = stored(SENT).filter((item) => item !== value)
      store(SENT, [...sent, value].slice(-50))
    }
    void props.onSend(value, sending, later)
  }

  function onKeyDown(event: KeyboardEvent) {
    if (suggestions().length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        const step = event.key === "ArrowDown" ? 1 : -1
        return void setCursor((cursor() + step + suggestions().length) % suggestions().length)
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault()
        return accept(suggestions()[cursor()])
      }
      if (event.key === "Escape") return void setSuggestions([])
    }
    const mod0 = event.metaKey || event.ctrlKey
    if (mod0 && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault()
      return stash()
    }
    // ↑ at the very start of the box (or in an empty one) goes back through what was
    // sent; ↓ comes forward again, and past the newest puts back what was there.
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !mod0 && !event.shiftKey && !event.altKey) {
      const atStart = area.selectionStart === 0 && area.selectionEnd === 0
      const atEnd = area.selectionStart === area.value.length
      if (event.key === "ArrowUp" && (atStart || !text() || recalling !== -1) && recall(-1)) return event.preventDefault()
      if (event.key === "ArrowDown" && recalling !== -1 && atEnd && recall(1)) return event.preventDefault()
    }
    if (event.key !== "Enter" || event.isComposing) return
    const mod = event.metaKey || event.ctrlKey
    // Return sends (⇧Return is a new line), or with that preference ⌘Return sends and
    // Return is a new line. While a thread works, ⌘⇧Return holds the message instead.
    if (prefs.sendWith === "enter" ? !event.shiftKey : mod) {
      event.preventDefault()
      send(prefs.sendWith === "enter" ? mod : event.shiftKey)
    }
  }

  return (
    <div
      class="composer"
      data-ui="composer"
      classList={{ dragging: dragging() }}
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        if (event.dataTransfer?.files.length) void add(event.dataTransfer.files)
      }}
    >
      <Show when={suggestions().length}>
        <div class="suggestions">
          <For each={suggestions()}>
            {(suggestion, index) => (
              <button
                class="popover-item"
                classList={{ active: index() === cursor() }}
                onMouseEnter={() => setCursor(index())}
                onMouseDown={(event) => {
                  event.preventDefault()
                  accept(suggestion)
                }}
              >
                <span class="popover-label mono">{suggestion.label}</span>
                <Show when={suggestion.detail}>
                  <span class="popover-aside">{suggestion.detail}</span>
                </Show>
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={files().length}>
        <div class="attachments">
          <For each={files()}>
            {(file, index) => (
              <div class="attachment">
                <img src={file.uri} alt={file.name} />
                <button title="Remove" onClick={() => setFiles(files().filter((_, position) => position !== index()))}>
                  <Icon name="close" size={10} />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={dictating() !== "off"}>
        <div class="dictating-line" aria-live="polite">
          <span class="dictating-orb" style={{ transform: `scale(${1 + micLevel() * 0.8})` }} />
          <span classList={{ quiet: !heard() }}>
            {heard() || (dictating() === "finishing" ? "Writing it down…" : "Listening…")}
          </span>
        </div>
      </Show>
      <textarea
        ref={area}
        rows={1}
        placeholder={props.placeholder}
        value={text()}
        onInput={(event) => {
          recalling = -1
          setText(event.currentTarget.value)
          resize()
          void lookup()
        }}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          const pasted = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith("image/"))
          if (!pasted.length) return
          event.preventDefault()
          void add(pasted)
        }}
      />
      <div class="composer-bar">
        <button class="chip icon" title="Attach an image" onClick={() => picker.click()}>
          <Icon name="attach" size={15} />
        </button>
        <button
          class="chip icon dictate"
          classList={{ on: dictating() !== "off" }}
          title={
            dictating() === "listening"
              ? "Listening. Release, or tap again, to finish (Esc to cancel)"
              : keys("Dictate: hold and talk, or tap to start and stop (⌥Space)")
          }
          aria-pressed={dictating() !== "off"}
          style={{ "--level": String(micLevel()) }}
          onPointerDown={(event) => {
            event.preventDefault()
            if (dictating() === "off") {
              pressedAt = Date.now()
              void startDictating()
            } else if (dictating() === "listening") void stopDictating()
          }}
          onPointerUp={() => {
            // Held rather than tapped: letting go is finishing.
            if (dictating() === "listening" && Date.now() - pressedAt > 450) void stopDictating()
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && dictation) {
              dictation.cancel()
              dictation = undefined
              setDictating("off")
              setHeard("")
            }
          }}
        >
          <Icon name="mic" size={15} />
        </button>
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            if (event.currentTarget.files) void add(event.currentTarget.files)
            event.currentTarget.value = ""
          }}
        />
        {props.chips}
        <span class="spacer" />
        <Show when={note()}>
          <span class="composer-note" role="status">
            {note()}
          </span>
        </Show>
        <Show when={props.busy}>
          <button class="round stop" title="Stop (Esc)" onClick={props.onStop}>
            <Icon name="stop" size={14} />
          </button>
        </Show>
        <button
          class="round send"
          data-ui="send"
          title={keys(props.busy ? "Return: read at the next step. ⌘Return: hold until it has finished" : "Send (Return)")}
          disabled={!text().trim() && files().length === 0}
          onClick={() => send()}
        >
          <Icon name="send" size={15} />
        </button>
      </div>
    </div>
  )
}
