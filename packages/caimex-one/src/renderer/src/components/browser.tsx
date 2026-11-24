import { createEffect, createSignal, For, type JSX, on, onCleanup, onMount, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { BrowserEvent, BrowserInventory } from "../api"
import { Icon } from "../icons"

// The agent's browser for one session. The pages are native views the main process
// places over this window, so this component draws the chrome (tabs, address bar) and
// a slot, and keeps reporting where that slot is; the page is laid over it.
//
// Opening this tab attaches the session's browser to the daemon, which is what lets
// the agent use its browser tools. It stays attached until "Stop", so switching tabs
// or sessions doesn't take the browser away mid-task.

const OVERLAY_SELECTOR = '.overlay, [role="dialog"], .modal'

const bridge = () => window.caimex.browser

const address = (input: string) => {
  const value = input.trim()
  if (!value) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(value)) return `http://${value}`
  if (/^[^\s]+\.[^\s]{2,}$/.test(value)) return `https://${value}`
  return `https://duckduckgo.com/?q=${encodeURIComponent(value)}`
}

export function BrowserView(props: { sessionID: string; directory: string; visible: boolean }): JSX.Element {
  const [inventory, setInventory] = createStore<BrowserInventory>({ tabs: [], focusedTabID: null })
  const [status, setStatus] = createSignal<"off" | "attaching" | "attached">("off")
  const [problem, setProblem] = createSignal<string>()
  const [typed, setTyped] = createSignal<string>()
  // Which native view shows each tab.
  const embeds = new Map<string, string>()
  const [embedsVersion, setEmbedsVersion] = createSignal(0)
  // An overlay (Settings, Library, Palette, Approvals, or any dialog) is up: native views would draw over it.
  const [covered, setCovered] = createSignal(false)

  const focused = () => inventory.tabs.find((tab) => tab.id === inventory.focusedTabID)

  const attach = async (sessionID = props.sessionID, directory = props.directory) => {
    setProblem(undefined)
    setStatus("attaching")
    try {
      await bridge().attach(sessionID, directory)
    } catch (cause) {
      if (props.sessionID !== sessionID) return
      setStatus("off")
      setProblem(cause instanceof Error ? cause.message : String(cause))
    }
  }

  onMount(() => {
    const off = bridge().onEvent((event: BrowserEvent) => {
      if (event.sessionID !== props.sessionID) return
      if (event.type === "state") {
        setInventory(reconcile(event.state, { key: "id" }))
        setProblem(event.error)
      } else if (event.type === "embed") {
        embeds.set(event.tabID, event.embed)
        setEmbedsVersion((n) => n + 1)
      } else if (event.type === "status") {
        if (event.status === "closed") {
          setStatus("off")
          if (event.reason && event.reason !== "closed")
            setProblem(
              event.reason === "replaced"
                ? "Another window took over this session's browser."
                : event.reason === "unsupported"
                  ? "This daemon has no browser plugin. Update Caimex to use the browser."
                  : event.reason,
            )
        } else setStatus(event.status)
      }
    })
    onCleanup(off)

    const updateCover = () => setCovered(!!document.querySelector(OVERLAY_SELECTOR))
    updateCover()
    const watch = new MutationObserver(updateCover)
    watch.observe(document.body, { childList: true, subtree: true })
    onCleanup(() => watch.disconnect())
  })

  // Pick up or attach the active session's browser on mount and across thread switches.
  createEffect(
    on(
      () => [props.sessionID, props.directory] as const,
      ([sessionID, directory]) => {
        for (const embed of embeds.values()) bridge().layout(embed, null)
        embeds.clear()
        setEmbedsVersion((n) => n + 1)
        setInventory(reconcile({ tabs: [], focusedTabID: null }, { key: "id" }))
        setStatus("off")
        setProblem(undefined)
        setTyped(undefined)

        void bridge()
          .state(sessionID)
          .then((current) => {
            if (props.sessionID !== sessionID) return
            if (!current) return void attach(sessionID, directory)
            for (const [tab, embed] of Object.entries(current.embeds)) embeds.set(tab, embed)
            setEmbedsVersion((n) => n + 1)
            setInventory(reconcile(current.state, { key: "id" }))
            setStatus(current.attached ? "attached" : "attaching")
          })
      },
    ),
  )

  // Keep the focused tab's view over the slot; every other view is off screen.
  let slot!: HTMLDivElement
  const [rect, setRect] = createSignal<DOMRect>()
  onMount(() => {
    const measure = () => setRect(slot.getBoundingClientRect())
    const observer = new ResizeObserver(measure)
    observer.observe(slot)
    window.addEventListener("resize", measure)
    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener("resize", measure)
    })
  })
  createEffect(() => {
    embedsVersion()
    rect()
    // The bars above the slot come and go with these; measure afresh rather than wait for
    // the observer, which only reports once the window paints.
    status()
    problem()
    const box = slot.getBoundingClientRect()
    const show = props.visible && !covered() && box && box.width > 0 ? box : null
    for (const [tab, embed] of embeds)
      bridge().layout(
        embed,
        tab === inventory.focusedTabID && show
          ? { x: show.x, y: show.y, width: show.width, height: show.height }
          : null,
      )
  })
  onCleanup(() => {
    for (const embed of embeds.values()) bridge().layout(embed, null)
  })

  const go = (event: SubmitEvent) => {
    event.preventDefault()
    const url = address(typed() ?? "")
    setTyped(undefined)
    // As in a browser: the page takes over, and the next click on the bar selects it all.
    ;(event.currentTarget as HTMLFormElement).querySelector("input")?.blur()
    if (!url) return
    const tab = focused()
    void (tab ? bridge().navigate(props.sessionID, tab.id, url) : bridge().open(props.sessionID, url))
  }

  const step = (direction: "back" | "forward" | "reload") => {
    const tab = focused()
    if (tab) void bridge().go(props.sessionID, tab.id, direction)
  }

  return (
    <div class="browser" data-ui="browser">
      <div class="browser-tabs">
        <For each={inventory.tabs}>
          {(tab) => (
            <div class="browser-tab" classList={{ active: tab.id === inventory.focusedTabID }}>
              <button
                type="button"
                class="browser-tab-btn"
                title={tab.url}
                onClick={() => void bridge().focus(props.sessionID, tab.id)}
              >
                <span class="truncate">{tab.loading ? "Loading…" : tab.title || tab.url || "New tab"}</span>
              </button>
              <button
                type="button"
                title="Close tab"
                aria-label="Close tab"
                onClick={() => void bridge().close(props.sessionID, tab.id)}
                class="browser-tab-close"
              >
                <Icon name="close" size={11} />
              </button>
            </div>
          )}
        </For>
        <button
          type="button"
          title="New tab"
          aria-label="New tab"
          disabled={status() !== "attached" && status() !== "attaching"}
          onClick={() => void bridge().open(props.sessionID, "about:blank")}
          class="ghost browser-tab-new"
        >
          <Icon name="plus" size={13} />
        </button>
        <div class="spacer" />
        <Show
          when={status() !== "off"}
          fallback={
            <button type="button" onClick={() => void attach()} class="ghost browser-toggle">
              Start
            </button>
          }
        >
          <span
            class="browser-status"
            classList={{ attached: status() === "attached", attaching: status() === "attaching" }}
            title={status() === "attached" ? "The agent can use this browser" : "Connecting…"}
          />
          <button
            type="button"
            onClick={() => void bridge().detach(props.sessionID)}
            title="Close the browser and take it away from the agent"
            class="ghost browser-toggle"
          >
            Stop
          </button>
        </Show>
      </div>
      <Show when={status() !== "off"}>
        <form onSubmit={go} class="browser-nav">
          <NavButton label="Back" disabled={!focused()?.canGoBack} onClick={() => step("back")}>
            <Icon name="right" size={13} class="flip" />
          </NavButton>
          <NavButton label="Forward" disabled={!focused()?.canGoForward} onClick={() => step("forward")}>
            <Icon name="right" size={13} />
          </NavButton>
          <NavButton label="Reload" disabled={!focused()} onClick={() => step("reload")}>
            <svg
              width={13}
              height={13}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M13.2 7.5A5.3 5.3 0 1 1 11.7 4.2M13.5 2.5v2.8h-2.8" />
            </svg>
          </NavButton>
          <input
            value={typed() ?? (!focused() || focused()!.url === "about:blank" ? "" : focused()!.url)}
            onInput={(event) => setTyped(event.currentTarget.value)}
            onBlur={() => setTyped(undefined)}
            onFocus={(event) => {
              bridge().focusApp()
              event.currentTarget.select()
            }}
            placeholder="Search or enter address"
            spellcheck={false}
            class="browser-address"
          />
        </form>
      </Show>
      <Show when={problem()}>
        <div class="browser-problem">{problem()}</div>
      </Show>
      <div ref={slot} class="browser-slot">
        <Show when={!inventory.tabs.length}>
          <div class="browser-empty">
            <Show
              when={status() === "attached"}
              fallback={<div>{status() === "attaching" ? "Connecting the browser…" : "The browser is off."}</div>}
            >
              <div class="browser-empty-title">No pages open</div>
              <div>Ask the agent to open a page, or type an address above.</div>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}

function NavButton(props: { label: string; disabled?: boolean; onClick: () => void; children: JSX.Element }) {
  return (
    <button
      type="button"
      title={props.label}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      class="ghost browser-nav-btn"
    >
      {props.children}
    </button>
  )
}
