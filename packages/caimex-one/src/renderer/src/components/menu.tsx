import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { matches } from "../format"
import { Portal } from "solid-js/web"
import { Icon } from "../icons"

export type MenuItem = {
  id: string
  label: string
  detail?: string
  // Shown at the right edge, e.g. a context size.
  aside?: string
  group?: string
  danger?: boolean
  checked?: boolean
}

// One popover for every picker in the app: a button that opens a list, filterable when
// the list is long, driven by the keyboard as readily as the mouse.
export function Menu(props: {
  items: MenuItem[]
  onPick: (id: string) => void
  children: JSX.Element
  class?: string
  title?: string
  searchable?: boolean
  placeholder?: string
  // Which way the list opens from the button.
  side?: "up" | "down"
  align?: "left" | "right"
  disabled?: boolean
  // A name for keyboard shortcuts to find this picker by (app.tsx).
  hook?: string
}) {
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [cursor, setCursor] = createSignal(0)
  let root!: HTMLDivElement
  let button!: HTMLButtonElement
  let pop: HTMLDivElement | undefined
  let input: HTMLInputElement | undefined
  // The list is drawn at the top of the window, not inside the button's own box, so a
  // scrolling list or a narrow column can't cut it off. It opens on the side asked for,
  // flips when there isn't room, and is kept inside the window.
  const [place, setPlace] = createSignal<{ left: number; top: number; maxHeight: number }>()
  function position() {
    if (!pop) return
    const anchor = button.getBoundingClientRect()
    const width = pop.offsetWidth
    const height = pop.offsetHeight
    const margin = 8
    const gap = 6
    const below = window.innerHeight - anchor.bottom - gap - margin
    const above = anchor.top - gap - margin
    const wantUp = (props.side ?? "down") === "up"
    const up = wantUp ? above >= Math.min(height, 200) || above > below : below < Math.min(height, 200) && above > below
    const room = up ? above : below
    const shown = Math.min(height, room)
    let left = props.align === "right" ? anchor.right - width : anchor.left
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin))
    const top = up ? anchor.top - gap - shown : anchor.bottom + gap
    setPlace({ left, top, maxHeight: room })
  }

  const shown = createMemo(() =>
    query() ? props.items.filter((item) => matches(`${item.label} ${item.detail ?? ""}`, query())) : props.items,
  )
  const close = () => {
    setOpen(false)
    setQuery("")
  }
  const pick = (item: MenuItem | undefined) => {
    if (!item) return
    close()
    props.onPick(item.id)
  }

  createEffect(() => {
    if (!open()) return setPlace(undefined)
    // Once the list is drawn (not on the next frame: a window in the background gets none).
    queueMicrotask(position)
    const reposition = () => position()
    window.addEventListener("resize", reposition)
    // A scroll anywhere would leave the list floating away from its button.
    const scrolled = (event: Event) => {
      if (pop && pop.contains(event.target as Node)) return
      close()
    }
    window.addEventListener("scroll", scrolled, true)
    document.addEventListener("keydown", onKey, true)
    onCleanup(() => {
      window.removeEventListener("resize", reposition)
      window.removeEventListener("scroll", scrolled, true)
      document.removeEventListener("keydown", onKey, true)
    })
    setCursor(
      Math.max(
        0,
        shown().findIndex((item) => item.checked),
      ),
    )
    queueMicrotask(() => input?.focus())
    const outside = (event: MouseEvent) => {
      const target = event.target as Node
      if (!root.contains(target) && !pop?.contains(target)) close()
    }
    document.addEventListener("mousedown", outside)
    onCleanup(() => document.removeEventListener("mousedown", outside))
  })

  function onKey(event: KeyboardEvent) {
    if (!open()) return
    if (event.key === "Escape") {
      event.stopPropagation()
      event.preventDefault()
      close()
      button.focus()
    } else if (event.key === "ArrowDown") {
      event.preventDefault()
      setCursor((cursor() + 1) % Math.max(1, shown().length))
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setCursor((cursor() - 1 + shown().length) % Math.max(1, shown().length))
    } else if (event.key === "Enter") {
      event.preventDefault()
      pick(shown()[cursor()])
    }
  }

  return (
    <div class="menu" ref={root}>
      <button
        ref={button}
        class={props.class ?? "chip"}
        data-picker={props.hook}
        title={props.title}
        disabled={props.disabled}
        aria-haspopup="listbox"
        aria-expanded={open()}
        onClick={() => setOpen(!open())}
      >
        {props.children}
      </button>
      <Show when={open()}>
        <Portal>
        <div
          ref={pop}
          class="popover floating"
          role="listbox"
          style={
            place()
              ? { left: `${place()!.left}px`, top: `${place()!.top}px`, "max-height": `${place()!.maxHeight}px` }
              : { left: "-9999px", top: "0px" }
          }
        >
          <Show when={props.searchable}>
            <input
              ref={input}
              class="popover-search"
              placeholder={props.placeholder ?? "Filter"}
              value={query()}
              onInput={(event) => {
                setQuery(event.currentTarget.value)
                setCursor(0)
              }}
            />
          </Show>
          <div class="popover-list">
            <For each={shown()}>
              {(item, index) => (
                <>
                  <Show when={item.group && item.group !== shown()[index() - 1]?.group}>
                    <div class="popover-group">{item.group}</div>
                  </Show>
                  <button
                    class="popover-item"
                    classList={{ active: index() === cursor(), danger: item.danger }}
                    role="option"
                    aria-selected={item.checked}
                    onMouseEnter={() => setCursor(index())}
                    onClick={() => pick(item)}
                  >
                    <span class="popover-text">
                      <span class="popover-label">{item.label}</span>
                      <Show when={item.detail}>
                        <span class="popover-detail">{item.detail}</span>
                      </Show>
                    </span>
                    <Show when={item.aside}>
                      <span class="popover-aside">{item.aside}</span>
                    </Show>
                    <Show when={item.checked}>
                      <Icon name="check" size={13} />
                    </Show>
                  </button>
                </>
              )}
            </For>
            <Show when={shown().length === 0}>
              <div class="popover-empty">Nothing matches</div>
            </Show>
          </div>
        </div>
        </Portal>
      </Show>
    </div>
  )
}
