import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import type { DictationSettings, Dictated } from "../api"
import { matches, relativeTime } from "../format"
import { Icon } from "../icons"

// Settings → Dictation: how dictating anywhere on the Mac behaves, the words it should
// know, and what was dictated lately.

const STYLES: [DictationSettings["style"], string, string][] = [
  ["clean", "Clean", "Without ums and false starts; “Tuesday, no, Thursday” comes out as Thursday"],
  ["verbatim", "Exact words", "Everything as said"],
  ["custom", "My own", "Follow instructions you write"],
]
const KEEP: [number, string][] = [
  [1, "A day"],
  [7, "A week"],
  [30, "A month"],
]

// "Alt+Space" as macOS writes it.
export const shortcutLabel = (shortcut: string) =>
  shortcut
    .split("+")
    .map((part) =>
      ({ Command: "⌘", CommandOrControl: "⌘", Control: "⌃", Alt: "⌥", Option: "⌥", Shift: "⇧", Space: "Space" })[
        part
      ] ?? part,
    )
    .join("")

// A key press as an Electron accelerator, once it has a modifier and a real key.
function accelerator(event: KeyboardEvent) {
  const key =
    event.code === "Space"
      ? "Space"
      : /^Key[A-Z]$/.test(event.code)
        ? event.code.slice(3)
        : /^Digit\d$/.test(event.code)
          ? event.code.slice(5)
          : /^F\d{1,2}$/.test(event.code)
            ? event.code
            : undefined
  if (!key) return undefined
  const parts = [
    event.metaKey && "Command",
    event.ctrlKey && "Control",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
  ].filter(Boolean) as string[]
  // A bare letter would fire every time it's typed.
  if (!parts.length && !/^F\d/.test(key)) return undefined
  return [...parts, key].join("+")
}

function Row(props: { label: string; hint?: string; children: JSX.Element }) {
  return (
    <div class="pref">
      <div class="pref-text">
        <span class="pref-label">{props.label}</span>
        <Show when={props.hint}>
          <span class="pref-hint">{props.hint}</span>
        </Show>
      </div>
      <div class="pref-control">{props.children}</div>
    </div>
  )
}

export function DictationSettingsPage() {
  const [current, { mutate }] = createResource(() => window.caimex.dictation.settings())
  const [models] = createResource(() => window.caimex.dictation.models().catch(() => []))
  const [canPaste, { refetch: recheck }] = createResource(() => window.caimex.dictation.canPaste())
  const [problem, setProblem] = createSignal<string>()
  const [recording, setRecording] = createSignal(false)

  async function save(change: Partial<DictationSettings>) {
    const next = { ...current()!, ...change }
    mutate(next)
    const result = await window.caimex.dictation.save(change)
    setProblem(result.ok ? undefined : result.error)
  }

  // Recording a new shortcut: the next key press with a modifier.
  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!recording()) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === "Escape") return setRecording(false)
      const shortcut = accelerator(event)
      if (!shortcut) return
      setRecording(false)
      void save({ shortcut })
    }
    window.addEventListener("keydown", onKey, true)
    onCleanup(() => window.removeEventListener("keydown", onKey, true))
  })

  const list = (text: string) =>
    text
      .split(/[\n,]/)
      .map((item) => item.trim())
      .filter(Boolean)

  return (
    <Show when={current()} fallback={<p class="lib-hint">Loading…</p>}>
      {(chosen) => (
        <>
          <h3>Dictation</h3>
          <p class="pref-intro">
            Type by talking, in any app. Press the shortcut, speak, press it again: the words are written where you were
            typing. In Caimex One, the mic in the message box does the same (hold it, or tap it).
          </p>
          <Row label="Shortcut" hint="Press to start, press again to finish. Esc cancels. ⌥⇧V pastes the last one again.">
            <button class="button quiet shortcut" classList={{ on: recording() }} onClick={() => setRecording(!recording())}>
              {recording() ? "Press the keys…" : chosen().shortcut ? shortcutLabel(chosen().shortcut) : "None"}
            </button>
          </Row>
          <Show when={problem()}>
            <p class="lib-error">{problem()}</p>
          </Show>
          <Row
            label="Typing into other apps"
            hint={
              canPaste()
                ? "Allowed. Your clipboard is put back after each paste."
                : "Caimex One needs Accessibility access to paste for you. Until then the words wait on the clipboard for ⌘V."
            }
          >
            <Show when={!canPaste()} fallback={<span class="pref-ok">Allowed</span>}>
              <button
                class="button"
                onClick={() => void window.caimex.dictation.askPaste().then(() => setTimeout(() => void recheck(), 1500))}
              >
                Allow…
              </button>
            </Show>
          </Row>

          <h3>How it writes</h3>
          <div class="style-choices" role="radiogroup">
            <For each={STYLES}>
              {([id, label, about]) => (
                <button
                  role="radio"
                  aria-checked={chosen().style === id}
                  class="style-choice"
                  onClick={() => void save({ style: id })}
                >
                  <span class="style-name">{label}</span>
                  <span class="style-about">{about}</span>
                </button>
              )}
            </For>
          </div>
          <Show when={chosen().style === "custom"}>
            <textarea
              class="field dictation-area"
              placeholder="For example: British spelling. Write numbers as digits. Turn spoken lists into bullet points."
              value={chosen().instructions}
              onChange={(event) => void save({ instructions: event.currentTarget.value })}
            />
          </Show>
          <Row
            label="Exact words in"
            hint="Apps where formatting would get in the way, such as terminals and code editors. Matched by name."
          >
            <input
              class="field"
              value={chosen().exactIn.join(", ")}
              onChange={(event) => void save({ exactIn: list(event.currentTarget.value) })}
            />
          </Row>
          <Row label="Speech model" hint="From your Caimex models. Best available picks one that's working.">
            <select class="field narrow" value={chosen().model} onChange={(event) => void save({ model: event.currentTarget.value })}>
              <option value="">Best available</option>
              <For each={models() ?? []}>
                {(model) => (
                  <option value={model.id}>
                    {model.id.startsWith("chat:") ? `${model.id.slice(5)} (listens)` : model.id}
                  </option>
                )}
              </For>
            </select>
          </Row>

          <h3>Words it should know</h3>
          <p class="pref-intro">Names, places, products and jargon, spelled the way you want them. One per line, or separated by commas.</p>
          <textarea
            class="field dictation-area"
            placeholder={"Caimex\nEconet\nTendai Moyo\nKubernetes"}
            value={chosen().vocabulary.join("\n")}
            onChange={(event) => void save({ vocabulary: list(event.currentTarget.value) })}
          />
          <Replacements value={chosen().replacements} onChange={(replacements) => void save({ replacements })} />

          <h3>Other</h3>
          <Row label="Sounds" hint="A soft tick when it starts and stops listening.">
            <button
              class="toggle"
              role="switch"
              aria-checked={chosen().sounds}
              aria-label="Sounds"
              onClick={() => void save({ sounds: !chosen().sounds })}
            >
              <span />
            </button>
          </Row>
          <Row label="Keep history for">
            <div class="filters">
              <For each={KEEP}>
                {([days, label]) => (
                  <button aria-selected={chosen().keepDays === days} onClick={() => void save({ keepDays: days })}>
                    {label}
                  </button>
                )}
              </For>
            </div>
          </Row>
          <History />
        </>
      )}
    </Show>
  )
}

function Replacements(props: { value: { from: string; to: string }[]; onChange: (value: { from: string; to: string }[]) => void }) {
  const [from, setFrom] = createSignal("")
  const [to, setTo] = createSignal("")
  const add = () => {
    if (!from().trim()) return
    props.onChange([...props.value.filter((item) => item.from !== from().trim()), { from: from().trim(), to: to() }])
    setFrom("")
    setTo("")
  }
  return (
    <>
      <h3>Replace</h3>
      <p class="pref-intro">When you say the first, write the second. Handy for things you type often.</p>
      <div class="replacements">
        <For each={props.value}>
          {(item) => (
            <div class="replacement">
              <span class="truncate">{item.from}</span>
              <Icon name="right" size={12} />
              <span class="truncate">{item.to || <em>nothing</em>}</span>
              <button
                class="ghost"
                title="Remove"
                onClick={() => props.onChange(props.value.filter((other) => other !== item))}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          )}
        </For>
        <form
          class="replacement new"
          onSubmit={(event) => {
            event.preventDefault()
            add()
          }}
        >
          <input class="field" placeholder="my email" value={from()} onInput={(event) => setFrom(event.currentTarget.value)} />
          <Icon name="right" size={12} />
          <input class="field" placeholder="name@example.com" value={to()} onInput={(event) => setTo(event.currentTarget.value)} />
          <button class="button quiet" type="submit" disabled={!from().trim()}>
            Add
          </button>
        </form>
      </div>
    </>
  )
}

function History() {
  const [items, { refetch }] = createResource(() => window.caimex.dictation.history())
  const [query, setQuery] = createSignal("")
  const [copied, setCopied] = createSignal<string>()
  onMount(() => onCleanup(window.caimex.dictation.on("history", () => void refetch())))
  const shown = createMemo(() =>
    (items() ?? []).filter((item: Dictated) => !query() || matches(`${item.text} ${item.app ?? ""}`, query())),
  )
  return (
    <>
      <h3>
        History <span class="count">{items()?.length ?? 0}</span>
      </h3>
      <div class="history-tools">
        <label class="search">
          <Icon name="search" size={14} />
          <input placeholder="Find something you said" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
        <Show when={items()?.length}>
          <button class="button quiet" onClick={() => void window.caimex.dictation.forget("all").then(() => refetch())}>
            Clear
          </button>
        </Show>
      </div>
      <For each={shown()} fallback={<p class="lib-hint">Nothing yet. What you dictate is kept here for a while.</p>}>
        {(item) => (
          <div class="history-item">
            <p>{item.text}</p>
            <div class="history-meta">
              <span>
                {relativeTime(item.at)}
                {item.app ? ` · ${item.app}` : ""}
                {item.went === "copied" ? " · left on the clipboard" : ""}
                {item.seconds ? ` · ${item.seconds}s` : ""}
              </span>
              <span class="spacer" />
              <button
                class="ghost"
                title="Copy"
                onClick={() =>
                  void navigator.clipboard.writeText(item.text).then(() => {
                    setCopied(item.id)
                    setTimeout(() => setCopied(undefined), 1200)
                  })
                }
              >
                <Icon name={copied() === item.id ? "check" : "copy"} size={13} />
              </button>
              <button class="ghost" title="Forget this one" onClick={() => void window.caimex.dictation.forget(item.id).then(() => refetch())}>
                <Icon name="close" size={13} />
              </button>
            </div>
            <Show when={item.raw && item.raw !== item.text}>
              <details class="history-raw">
                <summary>Before replacements</summary>
                {item.raw}
              </details>
            </Show>
          </div>
        )}
      </For>
    </>
  )
}
