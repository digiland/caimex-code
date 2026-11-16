import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { matches } from "../format"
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
}) {
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [cursor, setCursor] = createSignal(0)
  let root!: HTMLDivElement
  let input: HTMLInputElement | undefined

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
    if (!open()) return
    setCursor(
      Math.max(
        0,
        shown().findIndex((item) => item.checked),
      ),
    )
    queueMicrotask(() => input?.focus())
    const outside = (event: MouseEvent) => {
      if (!root.contains(event.target as Node)) close()
    }
    document.addEventListener("mousedown", outside)
    onCleanup(() => document.removeEventListener("mousedown", outside))
  })

  function onKey(event: KeyboardEvent) {
    if (!open()) return
    if (event.key === "Escape") {
      event.stopPropagation()
      close()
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
    <div class="menu" ref={root} onKeyDown={onKey}>
      <button
        class={props.class ?? "chip"}
        title={props.title}
        disabled={props.disabled}
        aria-haspopup="listbox"
        aria-expanded={open()}
        onClick={() => setOpen(!open())}
      >
        {props.children}
      </button>
      <Show when={open()}>
        <div class={`popover ${props.side ?? "down"} ${props.align ?? "left"}`} role="listbox">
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
      </Show>
    </div>
  )
}
