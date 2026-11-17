import { createSignal, onCleanup, onMount, Show } from "solid-js"
import type { FitAddon, Terminal } from "ghostty-web"
import type { Api } from "../api"

// The panel's shell outlives the panel: closing it (or reloading the app) leaves the shell
// running on the daemon, and opening it again reattaches, replaying what it printed.
const TERMINAL_TITLE = "Caimex One"

let ghostty: Promise<{ mod: typeof import("ghostty-web"); instance: unknown }> | undefined
const loadGhostty = () => {
  ghostty ??= import("ghostty-web")
    .then(async (mod) => ({ mod, instance: await mod.Ghostty.load() }))
    .catch((error) => {
      ghostty = undefined
      throw error
    })
  return ghostty
}

export function TerminalView(props: { api: Api; directory: string; visible: boolean }) {
  // Bumped to start over; `fresh` ends the current shell first.
  const [run, setRun] = createSignal({ id: 0, fresh: false })
  const [ptyID, setPtyID] = createSignal<string>()
  const restart = (fresh: boolean) => setRun((current) => ({ id: current.id + 1, fresh }))
  const end = async () => {
    const id = ptyID()
    if (id) await props.api.ptyRemove(props.directory, id).catch(() => {})
  }
  return (
    <div class="terminal" data-ui="terminal">
      <div class="terminal-bar">
        <span class="terminal-path mono" title={props.directory}>
          {props.directory}
        </span>
        <button class="ghost" title="End this shell and start a new one" onClick={() => restart(true)}>
          New shell
        </button>
        <button class="ghost" title="End this shell" onClick={() => void end()}>
          End
        </button>
      </div>
      <Show when={run()} keyed>
        {(current) => (
          <TerminalSession
            api={props.api}
            directory={props.directory}
            visible={props.visible}
            fresh={current.fresh}
            onPty={setPtyID}
            onRestart={() => restart(false)}
          />
        )}
      </Show>
    </div>
  )
}

function TerminalSession(props: {
  api: Api
  directory: string
  visible: boolean
  fresh: boolean
  onPty: (id: string | undefined) => void
  onRestart: () => void
}) {
  let host!: HTMLDivElement
  const [error, setError] = createSignal<string>()
  const [exited, setExited] = createSignal(false)
  const [reattached, setReattached] = createSignal(false)

  onMount(() => {
    let disposed = false
    let term: Terminal | undefined
    let fit: FitAddon | undefined
    let socket: WebSocket | undefined
    let ptyID: string | undefined
    let resizeTimer: ReturnType<typeof setTimeout> | undefined

    const resize = () => {
      if (!term || !fit || !ptyID) return
      fit.fit()
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        if (ptyID) void props.api.ptyResize(props.directory, ptyID, { rows: term!.rows, cols: term!.cols })
      }, 100)
    }
    const observer = new ResizeObserver(() => props.visible && resize())

    void (async () => {
      try {
        const { mod, instance } = await loadGhostty()
        if (disposed) return
        const styles = getComputedStyle(document.documentElement)
        const token = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback
        term = new mod.Terminal({
          cursorBlink: true,
          cursorStyle: "bar",
          fontSize: 12.5,
          fontFamily: token("--mono", "Menlo, monospace"),
          scrollback: 10_000,
          theme: {
            background: token("--code-bg", "#1b1b1c"),
            foreground: token("--code-ink", "#e6e8ec"),
            cursor: token("--code-ink", "#e6e8ec"),
          },
          ghostty: instance as never,
        })
        fit = new mod.FitAddon()
        term.loadAddon(fit)
        term.open(host)
        fit.fit()

        // This app's shell for the folder, if one is still running.
        const running = (await props.api.ptyList(props.directory).catch(() => [])).filter(
          (item) => item.title === TERMINAL_TITLE && item.cwd === props.directory && item.status === "running",
        )
        if (props.fresh)
          await Promise.all(running.map((item) => props.api.ptyRemove(props.directory, item.id).catch(() => {})))
        const existing = props.fresh ? undefined : running[0]
        const pty =
          existing ?? (await props.api.ptyCreate(props.directory, { cwd: props.directory, title: TERMINAL_TITLE }))
        ptyID = pty.id
        props.onPty(pty.id)
        setReattached(!!existing)
        if (disposed) return
        socket = new WebSocket(await props.api.ptySocketUrl(props.directory, pty.id))
        socket.binaryType = "arraybuffer"
        // Text frames are terminal output; binary frames are the daemon's control channel.
        socket.onmessage = (event) => {
          if (typeof event.data === "string") term?.write(event.data)
        }
        socket.onopen = () => resize()
        socket.onclose = () => {
          if (disposed) return
          setExited(true)
          props.onPty(undefined)
        }
        term.onData((data) => {
          if (socket?.readyState === WebSocket.OPEN) socket.send(data)
        })
        observer.observe(host)
        term.focus()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    })()

    onCleanup(() => {
      disposed = true
      observer.disconnect()
      clearTimeout(resizeTimer)
      socket?.close()
      term?.dispose()
    })
  })

  return (
    <div class="terminal-session">
      <Show when={error()}>
        <p class="terminal-note bad">Couldn't start a terminal: {error()}</p>
      </Show>
      <Show when={reattached() && !exited()}>
        <p class="terminal-note">Reattached to the shell that was already running here.</p>
      </Show>
      <Show when={exited()}>
        <p class="terminal-note">
          The shell ended.
          <button class="link" onClick={props.onRestart}>
            Start a new one
          </button>
        </p>
      </Show>
      <div ref={host} class="terminal-host" />
    </div>
  )
}
