import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js"
import { Icon } from "../icons"
import { keys } from "../keys"

// Find in a thread (⌘F). Matches are painted with the CSS Custom Highlight API, so the
// transcript's own DOM is never touched and a reply that is still streaming keeps
// streaming; the matches are worked out again as it grows.

declare const Highlight: { new (...ranges: Range[]): unknown }

export function FindBar(props: {
  root: () => HTMLElement | undefined
  // The thread stops following the bottom while the person looks at a match.
  onJump: () => void
  onClose: () => void
}) {
  const [query, setQuery] = createSignal("")
  const [ranges, setRanges] = createSignal<Range[]>([])
  const [at, setAt] = createSignal(0)
  let input!: HTMLInputElement
  const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights

  function collect() {
    const root = props.root()
    const needle = query().trim().toLocaleLowerCase()
    if (!root || needle.length < 2) return setRanges([])
    const found: Range[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest("button, .line-detail, script, style")
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    })
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.toLocaleLowerCase() ?? ""
      for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + needle.length)) {
        const range = document.createRange()
        range.setStart(node, index)
        range.setEnd(node, index + needle.length)
        found.push(range)
        if (found.length >= 2000) break
      }
    }
    setRanges(found)
    if (at() >= found.length) setAt(Math.max(0, found.length - 1))
  }

  function paint() {
    if (!highlights) return
    const list = ranges()
    const current = list[at()]
    highlights.set("find", new Highlight(...list.filter((range) => range !== current)))
    highlights.set("find-current", new Highlight(...(current ? [current] : [])))
  }

  function show(index: number) {
    const list = ranges()
    if (!list.length) return
    const next = (index + list.length) % list.length
    setAt(next)
    props.onJump()
    list[next].startContainer.parentElement?.scrollIntoView({ block: "center" })
  }

  createEffect(on(query, () => {
    setAt(0)
    collect()
    show(0)
  }, { defer: true }))
  createEffect(on([ranges, at], paint))

  onMount(() => {
    input.focus()
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(collect, 200)
    })
    const root = props.root()
    if (root) observer.observe(root, { childList: true, subtree: true, characterData: true })
    onCleanup(() => {
      observer.disconnect()
      clearTimeout(timer)
      highlights?.delete("find")
      highlights?.delete("find-current")
    })
  })

  return (
    <div class="find-bar" role="search">
      <Icon name="search" size={14} />
      <input
        ref={input}
        placeholder="Find in this thread"
        value={query()}
        onInput={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            show(at() + (event.shiftKey ? -1 : 1))
          }
          if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            props.onClose()
          }
        }}
      />
      <span class="find-count">
        {query().trim().length < 2 ? "" : ranges().length ? `${at() + 1} of ${ranges().length}` : "No matches"}
      </span>
      <button class="ghost" title={keys("Previous (⇧Return)")} disabled={!ranges().length} onClick={() => show(at() - 1)}>
        <Icon name="up" size={13} />
      </button>
      <button class="ghost" title="Next (Return)" disabled={!ranges().length} onClick={() => show(at() + 1)}>
        <Icon name="down" size={13} />
      </button>
      <button class="ghost" title="Close (Esc)" onClick={props.onClose}>
        <Icon name="close" size={13} />
      </button>
    </div>
  )
}
