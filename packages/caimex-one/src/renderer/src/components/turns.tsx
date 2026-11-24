import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { keys } from "../keys"

// The turn rail: one short mark per thing you said, down the right edge of a long
// thread, the one you are reading darker. Hovering opens the list in words; a click
// jumps there. ⌥⌘↑ and ⌥⌘↓ step from one of your messages to the next.

export type Turn = { id: string; text: string }

const FROM_TOP = 48

export function TurnRail(props: { turns: Turn[]; scroller: () => HTMLElement | undefined }) {
  const [current, setCurrent] = createSignal<string>()
  const [open, setOpen] = createSignal(false)

  const elementOf = (id: string) =>
    props.scroller()?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`) ?? undefined

  // The last of your messages that has scrolled past the top of the view.
  function locate() {
    const scroller = props.scroller()
    if (!scroller) return
    const top = scroller.getBoundingClientRect().top + FROM_TOP
    let found = props.turns[0]?.id
    for (const turn of props.turns) {
      const element = elementOf(turn.id)
      if (element && element.getBoundingClientRect().top <= top) found = turn.id
    }
    setCurrent(found)
  }

  function jump(id: string) {
    const scroller = props.scroller()
    const element = elementOf(id)
    if (!scroller || !element) return
    const offset = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    const target = Math.max(0, Math.min(scroller.scrollTop + offset - 16, scroller.scrollHeight - scroller.clientHeight))
    // A jump, not a glide: smooth scrolling stalls in a window that is out of sight and
    // then fights the next jump.
    scroller.scrollTop = target
    setCurrent(id)
  }

  function step(by: 1 | -1) {
    const at = props.turns.findIndex((turn) => turn.id === current())
    const next = props.turns[Math.max(0, Math.min(props.turns.length - 1, (at < 0 ? props.turns.length : at) + by))]
    if (next) jump(next.id)
  }

  onMount(() => {
    // The rail is placed before the scroll area, which exists a moment later.
    // Switching tabs can mount and unmount a thread in one go; by the time this runs its
    // props may be gone (reading them throws) and a listener added now would never be removed.
    let scroller: HTMLElement | undefined
    let disposed = false
    queueMicrotask(() => {
      if (disposed) return
      scroller = props.scroller()
      scroller?.addEventListener("scroll", onScroll, { passive: true })
      locate()
    })
    const onScroll = () => locate()
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return
      if (!props.turns.length) return
      event.preventDefault()
      step(event.key === "ArrowUp" ? -1 : 1)
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => {
      disposed = true
      scroller?.removeEventListener("scroll", onScroll)
      window.removeEventListener("keydown", onKey)
    })
  })

  const line = (text: string) => text.replace(/\s+/g, " ").trim() || "(a picture or file)"

  return (
    <Show when={props.turns.length >= 4}>
      <nav
        class="turn-rail"
        classList={{ open: open() }}
        aria-label="Your messages in this thread"
        onMouseEnter={() => {
          locate()
          setOpen(true)
        }}
        onMouseLeave={() => setOpen(false)}
      >
        <div class="turn-marks" aria-hidden="true">
          <For each={props.turns}>{(turn) => <span classList={{ current: turn.id === current() }} />}</For>
        </div>
        <Show when={open()}>
          <div class="turn-list popover">
            <For each={props.turns}>
              {(turn) => (
                <button classList={{ current: turn.id === current() }} onClick={() => jump(turn.id)} title={line(turn.text)}>
                  <span class="truncate">{line(turn.text)}</span>
                </button>
              )}
            </For>
            <span class="turn-hint">{keys("⌥⌘↑ ⌥⌘↓")} to step through</span>
          </div>
        </Show>
      </nav>
    </Show>
  )
}
