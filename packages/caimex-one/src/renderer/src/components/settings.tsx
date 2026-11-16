import { createMemo, createResource, createSignal, For, Match, Show, Switch, type JSX } from "solid-js"
import { ACCESS } from "../access"
import type { Theme } from "../api"
import { tidyPath } from "../format"
import { prefs, setPref, type Prefs } from "../prefs"
import { pickableRoles, roleLabel } from "../threads"
import type { Workspace } from "../workspace"

// Preferences, one section at a time. Each control says what it changes in plain words;
// anything that belongs to the assistant itself (agents, memory, connections) is in the
// Library, and this page points there rather than repeating it.

type Section = "general" | "appearance" | "voice" | "account" | "about"
const SECTIONS: [Section, string][] = [
  ["general", "General"],
  ["appearance", "Appearance"],
  ["voice", "Voice"],
  ["account", "Account"],
  ["about", "About"],
]
const THEMES: [Theme, string][] = [
  ["system", "Match macOS"],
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
  onClose: () => void
  onLibrary: (tab: "agents" | "connections" | "memory") => void
}) {
  const [section, setSection] = createSignal<Section>("general")
  return (
    <div class="overlay" onMouseDown={props.onClose}>
      <div
        class="dialog settings-page"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.key === "Escape" && props.onClose()}
      >
        <nav class="settings-nav">
          <h2>Settings</h2>
          <For each={SECTIONS}>
            {([id, label]) => (
              <button classList={{ current: section() === id }} onClick={() => setSection(id)}>
                {label}
              </button>
            )}
          </For>
          <div class="settings-nav-foot">
            <button onClick={() => props.onLibrary("agents")}>Agents…</button>
            <button onClick={() => props.onLibrary("connections")}>Connections…</button>
            <button onClick={() => props.onLibrary("memory")}>Memory…</button>
          </div>
        </nav>
        <div class="settings-body">
          <Switch>
            <Match when={section() === "general"}>
              <General ws={props.ws} />
            </Match>
            <Match when={section() === "appearance"}>
              <Appearance />
            </Match>
            <Match when={section() === "voice"}>
              <Voice onConnections={() => props.onLibrary("connections")} ws={props.ws} />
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
      <h3>General</h3>
      <Row label="Send a message with" hint="The other key adds a new line.">
        <Choice
          value={prefs.sendWith}
          options={[
            ["enter", "Return"],
            ["mod-enter", "⌘ Return"],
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
          Show in Finder
        </button>
      </Row>
    </>
  )
}

function Appearance() {
  const [theme, { refetch }] = createResource(() => window.caimex.theme.get())
  return (
    <>
      <h3>Appearance</h3>
      <Row label="Theme">
        <Choice
          value={theme.error ? "system" : (theme.latest ?? "system")}
          options={THEMES}
          onPick={(value) => void window.caimex.theme.set(value).then(() => refetch())}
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
    </>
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
        The mic in any thread's composer (⌘⇧V). Pause when you're done speaking; it answers out loud and can hand work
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

function Account(props: { ws: Workspace; onConnections: () => void }) {
  return (
    <>
      <h3>Caimex account</h3>
      <Row
        label={props.ws.signedIn() ? "Signed in" : props.ws.signedIn() === false ? "Not signed in" : "Checking…"}
        hint="Your Caimex sign-in is shared with the caimex command line and Caimex Code."
      >
        <Show when={props.ws.signedIn() === false}>
          <button class="button primary" onClick={() => void props.ws.signIn()}>
            Sign in
          </button>
        </Show>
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
  return (
    <>
      <h3>About</h3>
      <Row label="Caimex One">
        <span class="pref-value">{app.error ? "" : app.latest?.version}</span>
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
