import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  type JSX,
} from "solid-js"
import { ACCESS } from "../access"
import type { CustomTheme, PermissionState, Theme, UpdateStatus } from "../api"
import { Icon } from "../icons"
import { DictationSettingsPage } from "./dictation-settings"
import { RatingsSettingsPage, ToolsSettingsPage } from "./tools-settings"
import { applyTheme, appearanceOf, chooseAppearance, PRESETS, themes } from "../themes"
import { tidyPath } from "../format"
import { prefs, setPref, type Prefs } from "../prefs"
import { pickableRoles, roleLabel } from "../threads"
import type { Workspace } from "../workspace"
import { isMac, keys, local } from "../keys"

// Preferences, one section at a time. Each control says what it changes in plain words;
// anything that belongs to the assistant itself (agents, memory, connections) is in the
// Library, and this page points there rather than repeating it.

export type Section =
  | "general"
  | "appearance"
  | "dictation"
  | "voice"
  | "tools"
  | "ratings"
  | "permissions"
  | "account"
  | "about"

// Grouped so nine pages read as four small ones. The Library links below go to the
// other panels, and say so.
const GROUPS: { title: string; sections: [Section, string][] }[] = [
  {
    title: "App",
    sections: [
      ["general", "General"],
      ["appearance", "Appearance"],
    ],
  },
  {
    title: "Voice",
    sections: [
      ["dictation", "Dictation"],
      ["voice", "Voice"],
    ],
  },
  {
    title: "Assistant",
    sections: [
      ["tools", "Tools"],
      ["ratings", "Ratings"],
    ],
  },
  {
    title: "System",
    sections: [
      ["permissions", "Permissions"],
      ["account", "Account"],
      ["about", "About"],
    ],
  },
]

// Pages about macOS's own switches. Windows and Linux have no such panes to read or
// link to, and grant the microphone to the app without asking.
const MAC_ONLY = new Set<Section>(["permissions"])

// Each page says what it is for in one line, so the rows below need no preamble.
const PAGES: Record<Section, { title: string; note: string }> = {
  general: {
    title: "General",
    note: "How messages are sent, how new chats begin, and how much of the work the transcript keeps.",
  },
  appearance: {
    title: "Appearance",
    note: "Light or dark, text size, and the colours everything is drawn in.",
  },
  dictation: {
    title: "Dictation",
    note: "Type by talking anywhere in Caimex One, and teach it the words you use.",
  },
  voice: {
    title: "Voice",
    note: "How it sounds when it talks back, and which live-call models are ready.",
  },
  tools: {
    title: "Tools",
    note: "What it may use at all. An access level in a thread decides what it may do with them.",
  },
  ratings: {
    title: "Ratings",
    note: local("The replies you marked good or bad, kept on this Mac."),
  },
  permissions: {
    title: "Permissions",
    note: "What macOS lets Caimex One do, and where to change it.",
  },
  account: {
    title: "Account",
    note: "Your Caimex sign-in, shared with the caimex command line and Caimex Code.",
  },
  about: {
    title: "About",
    note: "Versions, and where its work runs.",
  },
}
const THEMES: [Theme, string][] = [
  ["system", local("Match macOS")],
  ["light", "Light"],
  ["dark", "Dark"],
]
const ZOOMS: [number, string][] = [
  [0.9, "Small"],
  [1, "Default"],
  [1.1, "Large"],
  [1.25, "Larger"],
]
const VOICES: { id: Prefs["voice"]; about: string }[] = [
  { id: "coral", about: "Warm, clear" },
  { id: "sage", about: "Calm, even" },
  { id: "alloy", about: "Neutral" },
  { id: "nova", about: "Bright" },
  { id: "shimmer", about: "Soft" },
  { id: "echo", about: "Low, steady" },
  { id: "onyx", about: "Deep" },
  { id: "fable", about: "Expressive" },
  { id: "ash", about: "Crisp" },
]

export function Settings(props: {
  ws: Workspace
  // Which page to open on; the account chip asks for its own.
  start?: Section
  onClose: () => void
  onLibrary: (tab: "agents" | "connections" | "memory") => void
}) {
  const [section, setSection] = createSignal<Section>(props.start ?? "general")
  return (
    <div class="overlay" onMouseDown={props.onClose}>
      <div
        class="dialog settings-page"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.key === "Escape" && props.onClose()}
      >
        <nav class="settings-nav">
          <h2>Settings</h2>
          <For each={GROUPS}>
            {(group) => (
              <div class="settings-group">
                <span class="settings-group-title">{group.title}</span>
                <For each={group.sections.filter(([id]) => isMac || !MAC_ONLY.has(id))}>
                  {([id, label]) => (
                    <button classList={{ current: section() === id }} onClick={() => setSection(id)}>
                      {label}
                    </button>
                  )}
                </For>
              </div>
            )}
          </For>
          <div class="settings-nav-foot">
            <span class="settings-group-title">Library</span>
            <button onClick={() => props.onLibrary("agents")}>Agents…</button>
            <button onClick={() => props.onLibrary("connections")}>Connections…</button>
            <button onClick={() => props.onLibrary("memory")}>Memory…</button>
          </div>
        </nav>
        <div class="settings-body">
          <header class="settings-head">
            <div>
              <h1 class="settings-title">{PAGES[section()].title}</h1>
              <p class="settings-note">{PAGES[section()].note}</p>
            </div>
            <button class="ghost" title="Close (Esc)" onClick={props.onClose}>
              <Icon name="close" size={14} />
            </button>
          </header>
          <Switch>
            <Match when={section() === "general"}>
              <General ws={props.ws} />
            </Match>
            <Match when={section() === "appearance"}>
              <Appearance />
            </Match>
            <Match when={section() === "dictation"}>
              <DictationSettingsPage />
            </Match>
            <Match when={section() === "voice"}>
              <Voice onConnections={() => props.onLibrary("connections")} ws={props.ws} />
            </Match>
            <Match when={section() === "tools"}>
              <ToolsSettingsPage />
            </Match>
            <Match when={section() === "ratings"}>
              <RatingsSettingsPage />
            </Match>
            <Match when={section() === "permissions"}>
              <Permissions />
            </Match>
            <Match when={section() === "account"}>
              <Account ws={props.ws} onConnections={() => props.onLibrary("connections")} />
            </Match>
            <Match when={section() === "about"}>
              <About ws={props.ws} />
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  )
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

function Choice<T extends string | number>(props: { value: T; options: [T, string][]; onPick: (value: T) => void }) {
  return (
    <div class="filters">
      <For each={props.options}>
        {([value, label]) => (
          <button aria-selected={props.value === value} onClick={() => props.onPick(value)}>
            {label}
          </button>
        )}
      </For>
    </div>
  )
}

function Toggle(props: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button
      class="toggle"
      role="switch"
      aria-checked={props.on}
      aria-label={props.label}
      onClick={() => props.onChange(!props.on)}
    >
      <span />
    </button>
  )
}

function General(props: { ws: Workspace }) {
  const roles = createMemo(() => pickableRoles(props.ws.catalog().agents))
  return (
    <>
      <Row label="Send a message with" hint="The other key adds a new line.">
        <Choice
          value={prefs.sendWith}
          options={[
            ["enter", keys("Return")],
            ["mod-enter", keys("⌘ Return")],
          ]}
          onPick={(value) => setPref("sendWith", value)}
        />
      </Row>
      <Row
        label="Notifications"
        hint="When a thread finishes or needs your answer while Caimex One is in the background."
      >
        <Toggle on={prefs.notify} label="Notifications" onChange={(on) => setPref("notify", on)} />
      </Row>
      <Row
        label="Steps it shows"
        hint="Once a reply is done. Questions, approvals and errors always show, and so do pictures it makes."
      >
        <Choice
          value={prefs.steps}
          options={[
            ["all", "Every step"],
            ["problems", "Only problems"],
            ["answer", "Just the answer"],
          ]}
          onPick={(value) => setPref("steps", value)}
        />
      </Row>
      <Row label="Show its thinking" hint="The model's reasoning, folded into the steps it took.">
        <Toggle on={prefs.showThinking} label="Show thinking" onChange={(on) => setPref("showThinking", on)} />
      </Row>
      <h3>New chats start with</h3>
      <Row label="Who does the work">
        <select
          class="field narrow"
          value={prefs.defaultRole}
          onChange={(event) => {
            setPref("defaultRole", event.currentTarget.value)
            props.ws.setRole(event.currentTarget.value)
          }}
        >
          <For each={roles()}>{(agent) => <option value={agent.id}>{roleLabel(agent.id)}</option>}</For>
        </select>
      </Row>
      <Row label="What it may do without asking">
        <Choice
          value={prefs.defaultAccess}
          options={ACCESS.map((item) => [item.id, item.label])}
          onPick={(value) => {
            setPref("defaultAccess", value)
            props.ws.setAccess(value)
          }}
        />
      </Row>
      <Row label="Where chats keep their files" hint={tidyPath(props.ws.places()?.work ?? "", props.ws.places()?.home)}>
        <button
          class="button quiet"
          title={tidyPath(props.ws.places()?.work ?? "", props.ws.places()?.home)}
          onClick={() => void window.caimex.reveal(props.ws.places()?.work ?? "")}
        >
          {local("Show in Finder")}
        </button>
      </Row>
    </>
  )
}

function Appearance() {
  const [theme, { refetch }] = createResource(() => window.caimex.theme.get())
  const [editing, setEditing] = createSignal<CustomTheme>()
  // The sidebar's appearance button can change this while the page is open.
  onMount(() => onCleanup(window.caimex.theme.onChange(() => void refetch())))
  const active = () => themes().active
  return (
    <>
      <Row
        label="Light or dark"
        hint={
          active()
            ? `${active()!.name} is a ${appearanceOf(active()!)} theme and decides the colours. Picking one of these leaves it and goes back to Caimex.`
            : undefined
        }
      >
        <Choice
          value={theme.error ? "system" : (theme.latest ?? "system")}
          options={THEMES}
          onPick={(value) => void chooseAppearance(value).then(() => refetch())}
        />
      </Row>
      <Row label="Text size">
        <Choice
          value={prefs.zoom}
          options={ZOOMS}
          onPick={(value) => {
            setPref("zoom", value)
            window.caimex.setZoom(value)
          }}
        />
      </Row>
      <h3>Colours</h3>
      <div class="theme-grid">
        <ThemeCard
          name="Caimex"
          canvas="#0b1a44"
          accent="#14e0a1"
          current={!active()}
          onPick={() => void window.caimex.themes.use(null)}
        />
        <For each={themes().themes}>
          {(item) => (
            <ThemeCard
              name={item.name}
              canvas={item.canvas ?? "#0b0d12"}
              accent={item.accent ?? "#14e0a1"}
              current={active()?.id === item.id}
              custom={!!item.css}
              onPick={() => void window.caimex.themes.use(item.id)}
              onEdit={() => setEditing({ ...item })}
              onRemove={() => void window.caimex.themes.remove(item.id)}
            />
          )}
        </For>
        <button class="theme-card new" onClick={() => setEditing({ id: "", ...PRESETS[0], name: "My theme" })}>
          <Icon name="plus" size={16} />
          New theme
        </button>
      </div>
      <p class="lib-hint">
        Or ask any agent, in any chat: “make Caimex One look like a quiet library at night”. It can change the
        colours and the layout, and you can always come back to Caimex here.
      </p>
      <Show when={editing()}>
        <ThemeEditor start={editing()!} onDone={() => setEditing(undefined)} />
      </Show>
    </>
  )
}

function ThemeCard(props: {
  name: string
  canvas: string
  accent: string
  current: boolean
  custom?: boolean
  onPick: () => void
  onEdit?: () => void
  onRemove?: () => void
}) {
  return (
    <div class="theme-card" classList={{ current: props.current }}>
      <button class="theme-swatch" style={{ background: props.canvas }} onClick={props.onPick} title={`Use ${props.name}`}>
        <span class="theme-swatch-bar" style={{ background: props.accent }} />
        <span class="theme-swatch-dot" style={{ background: props.accent }} />
      </button>
      <div class="theme-card-foot">
        <span class="truncate">{props.name}</span>
        <Show when={props.custom}>
          <span class="theme-tag" title="This theme changes the layout too">CSS</span>
        </Show>
        <span class="spacer" />
        <Show when={props.onEdit}>
          <button class="ghost" title="Edit" onClick={props.onEdit}>
            <Icon name="brush" size={12} />
          </button>
        </Show>
        <Show when={props.onRemove}>
          <button class="ghost" title="Remove" onClick={props.onRemove}>
            <Icon name="close" size={12} />
          </button>
        </Show>
      </div>
    </div>
  )
}

const themeID = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "theme"

// Changes show on the app itself as they are made; Cancel puts back what was there.
function ThemeEditor(props: { start: CustomTheme; onDone: () => void }) {
  const before = themes().active
  const [draft, setDraft] = createSignal<CustomTheme>({ ...props.start })
  const [error, setError] = createSignal<string>()
  const [showCss, setShowCss] = createSignal(!!props.start.css)
  createEffect(() => applyTheme({ ...draft(), id: draft().id || "draft" }))
  const update = (change: Partial<CustomTheme>) => setDraft({ ...draft(), ...change })
  function cancel() {
    applyTheme(before)
    props.onDone()
  }
  async function save() {
    const theme = draft()
    if (!theme.name.trim()) return setError("Give it a name.")
    try {
      await window.caimex.themes.save({ ...theme, id: theme.id || themeID(theme.name) })
      props.onDone()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }
  return (
    <div class="theme-editor">
      <div class="theme-presets">
        <For each={PRESETS}>
          {(preset) => (
            <button
              class="theme-preset"
              title={preset.name}
              style={{ background: preset.canvas, "--dot": preset.accent }}
              onClick={() =>
                update({
                  canvas: preset.canvas,
                  accent: preset.accent,
                  appearance: undefined,
                  ...(draft().name === "My theme" || PRESETS.some((item) => item.name === draft().name)
                    ? { name: preset.name }
                    : {}),
                })
              }
            />
          )}
        </For>
      </div>
      <Row label="Name">
        <input class="field narrow" value={draft().name} onInput={(event) => update({ name: event.currentTarget.value })} />
      </Row>
      <Row label="Background" hint="The main surface; panels and lines are mixed from it.">
        <input
          type="color"
          class="colour-input"
          value={draft().canvas ?? "#0b0d12"}
          onInput={(event) => update({ canvas: event.currentTarget.value, appearance: undefined })}
        />
      </Row>
      <Row label="Accent" hint="Buttons, links, focus, your messages and the sidebar's tint.">
        <input
          type="color"
          class="colour-input"
          value={draft().accent ?? "#14e0a1"}
          onInput={(event) => update({ accent: event.currentTarget.value })}
        />
      </Row>
      <Row label="Custom CSS" hint="For layout changes. Nothing in it may load from the web.">
        <button class="button quiet" onClick={() => setShowCss(!showCss())}>
          {showCss() ? "Hide" : "Edit CSS"}
        </button>
      </Row>
      <Show when={showCss()}>
        <textarea
          class="field theme-css"
          spellcheck={false}
          placeholder={"[data-ui=user-message] { border-radius: 4px; }\n[data-ui=sidebar] { width: 240px; }"}
          value={draft().css ?? ""}
          onInput={(event) => update({ css: event.currentTarget.value })}
        />
      </Show>
      <Show when={error()}>
        <p class="problem">{error()}</p>
      </Show>
      <div class="theme-editor-actions">
        <button class="button quiet" onClick={cancel}>
          Cancel
        </button>
        <button class="button primary" onClick={() => void save()}>
          Save and use
        </button>
      </div>
    </div>
  )
}

function Voice(props: { ws: Workspace; onConnections: () => void }) {
  const [live] = createResource(() =>
    props.ws
      .api()
      .voiceModels()
      .catch(() => []),
  )
  const [preview, setPreview] = createSignal<string>()
  async function listen(voice: Prefs["voice"]) {
    setPreview(voice)
    try {
      const result = await props.ws.api().rpc<{ audio: string; mime: string }>("caimexvoice", "speak", {
        text: "Hello. This is how I'll sound when we talk.",
        voice,
      })
      const bytes = Uint8Array.from(atob(result.audio), (char) => char.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mime }))
      const audio = new Audio(url)
      audio.onended = () => URL.revokeObjectURL(url)
      await audio.play()
    } catch {
      // Speech needs a signed-in Caimex account; the voice is still saved.
    } finally {
      setPreview(undefined)
    }
  }
  return (
    <>
      <h3>Talk</h3>
      <p class="pref-intro">
        The mic in any thread's composer ({keys("⌘⇧V")}). Pause when you're done speaking; it answers out loud and can hand work
        to the thread. Runs through your Caimex account.
      </p>
      <div class="voice-grid">
        <For each={VOICES}>
          {(voice) => (
            <button
              classList={{ current: prefs.voice === voice.id }}
              onClick={() => {
                setPref("voice", voice.id)
                void listen(voice.id)
              }}
            >
              <span class="pref-label">{voice.id[0].toUpperCase() + voice.id.slice(1)}</span>
              <span class="pref-hint">{preview() === voice.id ? "Playing…" : voice.about}</span>
            </button>
          )}
        </For>
      </div>
      <h3>Live calls</h3>
      <p class="pref-intro">
        A real-time conversation with a model that speaks natively. Each provider needs its own account connected.
      </p>
      <For each={live.error ? [] : (live.latest ?? [])}>
        {(model) => (
          <Row label={model.model} hint={`${model.provider} · ${model.transports.join(", ")}`}>
            <Show
              when={model.available}
              fallback={
                <button class="button quiet" onClick={props.onConnections}>
                  Connect {model.provider}…
                </button>
              }
            >
              <span class="pref-value good">
                {model.transports.includes("webrtc") ? "Ready" : "Connected (not yet supported here)"}
              </span>
            </Show>
          </Row>
        )}
      </For>
    </>
  )
}

const PERMISSION_TEXT: Record<PermissionState, string> = {
  granted: "On",
  denied: "Off",
  "not-determined": "Not asked yet",
  restricted: "Blocked by macOS",
  unknown: "Unknown",
}

// macOS owns these switches: the app can read them, ask for the microphone, and send the
// person to the pane where the rest are changed. The status is re-read on focus, because
// that is when someone comes back from System Settings.
function Permissions() {
  const [state, { refetch }] = createResource(() => window.caimex.permissions.get())
  onMount(() => {
    const again = () => void refetch()
    window.addEventListener("focus", again)
    onCleanup(() => window.removeEventListener("focus", again))
  })
  const value = (name: "microphone" | "screen" | "accessibility") => (state.error ? undefined : state.latest?.[name])
  const open = (name: "microphone" | "accessibility" | "screen" | "notifications") =>
    void window.caimex.permissions.open(name)
  const ask = async (name: "microphone" | "accessibility") => {
    await window.caimex.permissions.ask(name)
    void refetch()
  }
  return (
    <>
      <p class="pref-intro">
        macOS asks once for each of these, and only System Settings can change them afterwards. This page reads the
        same switches and checks again when you come back.
      </p>
      <Permission
        label="Microphone"
        hint="Dictation (⌥Space) and voice. Asking shows the system prompt."
        state={value("microphone")}
        onAsk={() => void ask("microphone")}
        onOpen={() => open("microphone")}
      />
      <Permission
        label="Accessibility"
        hint="Lets Caimex One paste dictation into other apps; without it, you paste it yourself."
        state={value("accessibility")}
        onOpen={() => open("accessibility")}
      />
      <Permission
        label="Screen recording"
        hint="For showing the screen or a window in a thread."
        state={value("screen")}
        onOpen={() => open("screen")}
      />
      <Row label="Notifications" hint="If its notifications don't appear, they may be off in System Settings.">
        <button class="button" onClick={() => open("notifications")}>
          System Settings
        </button>
      </Row>
    </>
  )
}

function Permission(props: {
  label: string
  hint: string
  state?: PermissionState
  onAsk?: () => void
  onOpen: () => void
}) {
  return (
    <Row label={props.label} hint={props.hint}>
      <div class="pref-actions">
        <span class="pref-value" classList={{ good: props.state === "granted" }}>
          {props.state ? PERMISSION_TEXT[props.state] : "…"}
        </span>
        <Show when={props.onAsk && props.state === "not-determined"}>
          <button class="button quiet" onClick={props.onAsk}>
            Ask
          </button>
        </Show>
        <button class="button" onClick={props.onOpen}>
          System Settings
        </button>
      </div>
    </Row>
  )
}

function Account(props: { ws: Workspace; onConnections: () => void }) {
  return (
    <>
      <Row label="Your name" hint="Shown beside your sign-in in the sidebar. The Caimex key doesn't carry one.">
        <input
          class="field narrow"
          placeholder="Caimex"
          value={prefs.accountName}
          onInput={(event) => setPref("accountName", event.currentTarget.value)}
        />
      </Row>
      <Row
        label={
          props.ws.signedIn()
            ? props.ws.account()?.label
              ? `Signed in as ${props.ws.account()!.label}`
              : "Signed in"
            : props.ws.signedIn() === false
              ? "Not signed in"
              : "Checking…"
        }
        hint="Your Caimex sign-in is shared with the caimex command line and Caimex Code."
      >
        <Show when={props.ws.signedIn() === false}>
          <button class="button primary" onClick={() => void props.ws.signIn()}>
            Sign in
          </button>
        </Show>
        <Show when={props.ws.signedIn() && props.ws.account()?.ids.length}>
          <button class="button" onClick={() => props.ws.signOut()}>
            Sign out
          </button>
        </Show>
      </Row>
      <Row label="Manage your account" hint="Plan, usage and billing, on caimex.ai.">
        <button class="button" onClick={() => void window.caimex.openExternal("https://caimex.ai")}>
          Open caimex.ai
        </button>
      </Row>
      <Row label="Other accounts" hint="OpenAI, Anthropic, xAI (Grok), Google and more, for their models and voices.">
        <button class="button" onClick={props.onConnections}>
          Open Connections
        </button>
      </Row>
    </>
  )
}

function About(props: { ws: Workspace }) {
  const [app] = createResource(() => window.caimex.info())
  const [ready, setReady] = createSignal<{ version: string }>()
  const [check, setCheck] = createSignal<UpdateStatus>()

  onMount(() => {
    void window.caimex.update.state().then((value) => value && setReady(value))
    onCleanup(window.caimex.update.onReady(setReady))
  })

  async function checkNow() {
    setCheck({ status: "checking" })
    const result = await window.caimex.update.check().catch((error) => ({
      status: "error" as const,
      message: error instanceof Error ? error.message : String(error),
    }))
    setCheck(result)
    if (result.status === "ready" && result.version) setReady({ version: result.version })
  }

  const updateHint = () => {
    const readyUpdate = ready()
    if (readyUpdate) return `Update v${readyUpdate.version} is ready to install.`
    const state = check()
    if (!state) return undefined
    if (state.status === "checking") return "Checking for updates…"
    if (state.status === "available") return `Downloading v${state.version}…`
    if (state.status === "up-to-date") return "You are up to date."
    return state.message
  }

  return (
    <>
      <Row label="Caimex One" hint={updateHint()}>
        <div class="pref-actions">
          <span class="pref-value">{app.error ? "" : app.latest?.version}</span>
          <Show
            when={ready()}
            fallback={
              <button
                class="button"
                disabled={check()?.status === "checking"}
                onClick={() => void checkNow()}
              >
                {check()?.status === "checking" ? "Checking…" : "Check for updates"}
              </button>
            }
          >
            {(update) => (
              <button class="button primary" onClick={() => void window.caimex.update.install()}>
                Restart & install (v{update().version})
              </button>
            )}
          </Show>
        </div>
      </Row>
      <Row
        label="Background service"
        hint="Shared with the caimex command line: threads started in either show up in both."
      >
        <span class="pref-value">{props.ws.version() ?? "…"}</span>
      </Row>
      <Row label="Goals" hint="Whether /goal runs in the service (keeps going with the app closed) or in this app.">
        <span class="pref-value">{props.ws.serviceGoals() ? "In the service" : "In this app"}</span>
      </Row>
    </>
  )
}
