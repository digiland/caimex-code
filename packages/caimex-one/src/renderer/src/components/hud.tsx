import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { chime, Dictation, micDenied } from "../dictation"

// The dictation overlay: a small pill at the bottom of the screen while you dictate in
// another app. It never takes focus (main/dictation.ts shows it inactive), so whatever
// you were typing in stays in front and the words are pasted there when you finish.

type Phase = "idle" | "listening" | "finishing" | "error"

export function Hud() {
  const [phase, setPhase] = createSignal<Phase>("idle")
  const [text, setText] = createSignal("")
  const [pending, setPending] = createSignal(0)
  const [level, setLevel] = createSignal(0)
  const [where, setWhere] = createSignal<string>()
  const [exact, setExact] = createSignal(false)
  const [problem, setProblem] = createSignal<string>()
  let current: Dictation | undefined
  let sounds = true

  async function start(input: { app?: string; exact?: boolean; sounds?: boolean }) {
    current?.cancel()
    setText("")
    setPending(0)
    setProblem(undefined)
    setWhere(input.app)
    setExact(!!input.exact)
    sounds = input.sounds !== false
    const dictation = new Dictation({
      exact: input.exact,
      onText: (words, waiting) => {
        setText(words)
        setPending(waiting)
      },
      onLevel: setLevel,
    })
    current = dictation
    setPhase("listening")
    try {
      await dictation.start()
      if (sounds) chime(true)
    } catch (error) {
      const denied = error instanceof DOMException && error.name === "NotAllowedError"
      fail(denied ? micDenied : String(error instanceof Error ? error.message : error))
    }
  }

  async function finish() {
    const dictation = current
    if (!dictation) return
    setPhase("finishing")
    if (sounds) chime(false)
    try {
      const result = await dictation.finish()
      current = undefined
      window.caimex.dictation.done(result.text, result.model)
      setPhase("idle")
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }
  }

  function fail(message: string) {
    current?.cancel()
    current = undefined
    setProblem(message)
    setPhase("error")
    window.caimex.dictation.failed(message)
  }

  onMount(() => {
    document.documentElement.classList.add("hud-page")
    const off = [
      window.caimex.dictation.on("start", (value) => void start((value ?? {}) as { app?: string; exact?: boolean })),
      window.caimex.dictation.on("finish", () => void finish()),
      window.caimex.dictation.on("cancel", () => {
        current?.cancel()
        current = undefined
        setPhase("idle")
      }),
    ]
    onCleanup(() => off.forEach((stop) => stop()))
  })

  // The last stretch of what was said, so the pill stays one or two lines.
  const tail = () => {
    const words = text()
    return words.length > 140 ? `…${words.slice(-140)}` : words
  }

  return (
    <div class="hud" classList={{ [phase()]: true }} role="status" aria-live="polite">
      <span class="hud-orb" style={{ transform: `scale(${1 + level() * 0.9})` }} />
      <div class="hud-body">
        <Show
          when={phase() !== "error"}
          fallback={<span class="hud-problem">{problem()}</span>}
        >
          <span class="hud-text" classList={{ empty: !text() }}>
            {text() ? tail() : phase() === "finishing" ? "Finishing…" : "Listening"}
            <Show when={pending() > 0 && text()}>
              <span class="hud-dots">…</span>
            </Show>
          </span>
          <span class="hud-meta">
            {phase() === "finishing"
              ? pending()
                ? "Writing the last words"
                : "Pasting"
              : `${where() ? `Into ${where()}` : "Dictating"}${exact() ? " · exact words" : ""} · same shortcut to finish · Esc to cancel`}
          </span>
        </Show>
      </div>
    </div>
  )
}
