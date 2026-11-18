import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import type { Api, Integration, SignInAttempt } from "../api"
import { matches } from "../format"
import { Icon } from "../icons"
import { local } from "../keys"

// Everything the assistant can reach. Model accounts are the service's own integrations,
// connected natively: a subscription sign-in where the provider offers one (ChatGPT,
// SuperGrok, Caimex), otherwise an API key. Tool servers (MCP) add abilities, from a
// short catalogue that needs at most a token, or by hand.

const FEATURED = ["caimex", "openai", "anthropic", "xai", "google", "openrouter", "mistral", "deepseek", "groq"]
const BLURB: Record<string, string> = {
  caimex: "Your Caimex gateway: every model your workspace allows",
  openai: "GPT models; sign in with a ChatGPT plan or use an API key",
  anthropic: "Claude models",
  xai: "Grok; sign in with a SuperGrok subscription or use an API key",
  google: "Gemini models",
  openrouter: "Hundreds of models through one key",
  mistral: "Mistral and Codestral",
  deepseek: "DeepSeek chat and reasoning",
  groq: "Very fast open models",
}

type Catalogue = {
  id: string
  name: string
  about: string
  // A web address, or a command run here.
  target: string
  // Values to ask for, passed to the server as environment variables.
  asks?: { key: string; label: string; secret?: boolean }[]
}

const TOOLS: Catalogue[] = [
  {
    id: "browser",
    name: "Browser",
    about: "Open pages, click, fill forms, take screenshots",
    target: "npx -y @playwright/mcp@latest",
  },
  {
    id: "github",
    name: "GitHub",
    about: "Issues, pull requests, code search across your repositories",
    target: "npx -y @modelcontextprotocol/server-github",
    asks: [{ key: "GITHUB_PERSONAL_ACCESS_TOKEN", label: "Personal access token", secret: true }],
  },
  { id: "notion", name: "Notion", about: "Read and write your Notion pages", target: "https://mcp.notion.com/mcp" },
  { id: "linear", name: "Linear", about: "Issues and projects in Linear", target: "https://mcp.linear.app/mcp" },
  {
    id: "slack",
    name: "Slack",
    about: "Read channels and post messages",
    target: "npx -y @modelcontextprotocol/server-slack",
    asks: [
      { key: "SLACK_BOT_TOKEN", label: "Bot token (xoxb-…)", secret: true },
      { key: "SLACK_TEAM_ID", label: "Workspace ID" },
    ],
  },
  {
    id: "postgres",
    name: "Postgres",
    about: "Query a database, read-only",
    target: "npx -y @modelcontextprotocol/server-postgres",
    asks: [{ key: "ARG", label: "Connection URL (postgres://…)", secret: true }],
  },
]

function configFor(target: string, values: Record<string, string> = {}) {
  if (/^https?:\/\//.test(target)) return { type: "remote", url: target }
  const { ARG, ...environment } = values
  return {
    type: "local",
    command: [...target.split(/\s+/), ...(ARG ? [ARG] : [])],
    ...(Object.keys(environment).length ? { environment } : {}),
  }
}

export function Connections(props: { api: Api; directory: string | undefined; onChanged: () => void }) {
  return (
    <>
      <Accounts api={props.api} onChanged={props.onChanged} />
      <Tools api={props.api} directory={props.directory} />
    </>
  )
}

function Accounts(props: { api: Api; onChanged: () => void }) {
  const [all, { refetch }] = createResource(() => props.api.integrations().catch(() => [] as Integration[]))
  const [query, setQuery] = createSignal("")
  const list = () => (all.error ? [] : (all.latest ?? []))
  const featured = createMemo(() =>
    FEATURED.map((id) => list().find((item) => item.id === id)).filter((item): item is Integration => !!item),
  )
  const others = createMemo(() =>
    query().trim()
      ? list()
          .filter((item) => !FEATURED.includes(item.id) && matches(`${item.name} ${item.id}`, query()))
          .slice(0, 12)
      : list().filter((item) => !FEATURED.includes(item.id) && item.connections.length),
  )
  const changed = () => {
    void refetch()
    props.onChanged()
  }
  return (
    <section class="lib-group">
      <h3>Model accounts</h3>
      <p class="lib-hint">Connect the providers you use; their models join the model picker and your agents.</p>
      <For each={featured()}>{(item) => <Account api={props.api} integration={item} onChanged={changed} />}</For>
      <label class="search wide">
        <Icon name="search" size={14} />
        <input
          placeholder={`Find another provider (${list().length} available)`}
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
      </label>
      <For each={others()}>{(item) => <Account api={props.api} integration={item} onChanged={changed} />}</For>
    </section>
  )
}

function Account(props: { api: Api; integration: Integration; onChanged: () => void }) {
  const [open, setOpen] = createSignal(false)
  const [key, setKey] = createSignal("")
  const [attempt, setAttempt] = createSignal<SignInAttempt>()
  const [code, setCode] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const connected = () => props.integration.connections.length > 0
  const oauth = () => props.integration.methods.filter((method) => method.type === "oauth" && method.id)
  const takesKey = () => props.integration.methods.some((method) => method.type === "key")
  const id = () => props.integration.id

  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError(undefined)
    try {
      await work()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }
  const signIn = (methodID: string) =>
    run(async () => {
      const started = await props.api.startSignIn(methodID, id())
      setAttempt(started)
      await window.caimex.openExternal(started.url)
      if (started.mode === "code") return
      for (let tries = 0; tries < 150; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        const status = await props.api.signInStatus(started.attemptID, id())
        if (status.status === "pending") continue
        setAttempt(undefined)
        if (status.status === "complete") return props.onChanged()
        throw new Error(status.status === "failed" ? status.message : "The sign-in timed out. Try again.")
      }
    })

  return (
    <div class="account" classList={{ open: open() }}>
      <button class="lib-row" onClick={() => setOpen(!open())}>
        <span class={`dot ${connected() ? "read" : ""}`} />
        <span class="lib-name">{props.integration.name}</span>
        <span class="lib-detail">{connected() ? "Connected" : (BLURB[id()] ?? "")}</span>
        <Icon name={open() ? "chevron" : "right"} size={12} />
      </button>
      <Show when={open()}>
        <div class="account-body">
          <For each={props.integration.connections}>
            {(connection) => (
              <div class="lib-row static">
                <span class="lib-detail">
                  {connection.type === "credential" ? (connection.label ?? "Connected") : `From ${connection.name}`}
                </span>
                <Show when={connection.type === "credential"}>
                  <button
                    class="button quiet"
                    onClick={() =>
                      void run(async () => {
                        await props.api.signOut((connection as { id: string }).id)
                        props.onChanged()
                      })
                    }
                  >
                    Disconnect
                  </button>
                </Show>
              </div>
            )}
          </For>
          <div class="account-methods">
            <For each={oauth()}>
              {(method) => (
                <button class="button" disabled={busy()} onClick={() => void signIn(method.id!)}>
                  {method.label ?? "Sign in"}
                </button>
              )}
            </For>
          </div>
          <Show when={attempt()}>
            {(current) => (
              <div class="account-attempt">
                <p class="lib-hint">{current().instructions}</p>
                <Show when={current().mode === "code"}>
                  <div class="memory-entry">
                    <input
                      class="field"
                      placeholder="Paste the code"
                      value={code()}
                      onInput={(event) => setCode(event.currentTarget.value)}
                    />
                    <button
                      class="button primary"
                      disabled={!code().trim() || busy()}
                      onClick={() =>
                        void run(async () => {
                          await props.api.finishSignIn(current().attemptID, code().trim(), id())
                          setAttempt(undefined)
                          props.onChanged()
                        })
                      }
                    >
                      Finish
                    </button>
                  </div>
                </Show>
              </div>
            )}
          </Show>
          <Show when={takesKey()}>
            <div class="memory-entry">
              <input
                class="field"
                type="password"
                placeholder="API key"
                value={key()}
                onInput={(event) => setKey(event.currentTarget.value)}
              />
              <button
                class="button"
                disabled={!key().trim() || busy()}
                onClick={() =>
                  void run(async () => {
                    await props.api.useKey(key().trim(), id())
                    setKey("")
                    props.onChanged()
                  })
                }
              >
                Save key
              </button>
            </div>
          </Show>
          <Show when={error()}>
            <p class="lib-error">{error()}</p>
          </Show>
        </div>
      </Show>
    </div>
  )
}

function Tools(props: { api: Api; directory: string | undefined }) {
  const [servers, { refetch }] = createResource(() => props.api.mcp(props.directory).catch(() => []))
  const [plugins] = createResource(() => props.api.plugins().catch(() => []))
  const [adding, setAdding] = createSignal<Catalogue>()
  const [values, setValues] = createSignal<Record<string, string>>({})
  const [name, setName] = createSignal("")
  const [target, setTarget] = createSignal("")
  const [error, setError] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const connected = () => new Set((servers.error ? [] : (servers.latest ?? [])).map((server) => server.name))

  async function connect(label: string, config: Record<string, unknown>) {
    setBusy(true)
    setError(undefined)
    try {
      await window.caimex.mcpConfig.save(label, config)
      await props.api.addMcp(label, config)
      setAdding(undefined)
      setValues({})
      setName("")
      setTarget("")
      void refetch()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      void refetch()
    } finally {
      setBusy(false)
    }
  }
  const shownPlugins = () =>
    (plugins.error ? [] : (plugins.latest ?? [])).filter(
      (plugin) => plugin.source.type !== "builtin" && !plugin.id.startsWith("opencode."),
    )

  return (
    <>
      <section class="lib-group">
        <h3>Tools</h3>
        <p class="lib-hint">
          Extra abilities for the assistant. Web search and reading pages are built in. Tokens are kept in your Caimex
          config on {local("this Mac")}.
        </p>
        <div class="tool-grid">
          <For each={TOOLS}>
            {(tool) => (
              <button
                class="tool-card"
                classList={{ on: connected().has(tool.id) }}
                onClick={() => {
                  if (connected().has(tool.id)) return
                  if (tool.asks?.length) return setAdding(tool)
                  void connect(tool.id, configFor(tool.target))
                }}
              >
                <span class="lib-name">{tool.name}</span>
                <span class="tool-about">{tool.about}</span>
                <span class="tool-state">{connected().has(tool.id) ? "Connected" : "Connect"}</span>
              </button>
            )}
          </For>
        </div>
        <Show when={adding()}>
          {(tool) => (
            <div class="account-attempt">
              <For each={tool().asks}>
                {(ask) => (
                  <input
                    class="field"
                    type={ask.secret ? "password" : "text"}
                    placeholder={`${tool().name}: ${ask.label}`}
                    value={values()[ask.key] ?? ""}
                    onInput={(event) => setValues({ ...values(), [ask.key]: event.currentTarget.value })}
                  />
                )}
              </For>
              <div class="dialog-actions">
                <button class="button quiet" onClick={() => setAdding(undefined)}>
                  Cancel
                </button>
                <button
                  class="button primary"
                  disabled={busy() || tool().asks!.some((ask) => !values()[ask.key]?.trim())}
                  onClick={() => void connect(tool().id, configFor(tool().target, values()))}
                >
                  {busy() ? "Connecting…" : `Connect ${tool().name}`}
                </button>
              </div>
            </div>
          )}
        </Show>
        <For each={servers.error ? [] : (servers.latest ?? [])}>
          {(server) => (
            <div class="lib-row static">
              <span
                class={`dot ${server.status.status === "connected" ? "read" : server.status.status === "pending" ? "write" : "run"}`}
              />
              <span class="lib-name">{server.name}</span>
              <span class="lib-detail">{server.status.error ?? server.status.status}</span>
              <button
                class="ghost"
                title="Disconnect and remove"
                onClick={() =>
                  void Promise.all([
                    props.api.removeMcp(server.name).catch(() => {}),
                    window.caimex.mcpConfig.remove(server.name),
                  ]).then(() => refetch())
                }
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          )}
        </For>
        <div class="mcp-add">
          <input
            class="field"
            placeholder="Name"
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
          />
          <input
            class="field"
            placeholder="Any MCP server: command (npx -y …) or https:// address"
            value={target()}
            onInput={(event) => setTarget(event.currentTarget.value)}
          />
          <button
            class="button"
            disabled={busy() || !name().trim() || !target().trim()}
            onClick={() =>
              void connect(
                name()
                  .trim()
                  .replace(/[^\w-]/g, "-"),
                configFor(target().trim()),
              )
            }
          >
            Add
          </button>
        </div>
        <Show when={error()}>
          <p class="lib-error">{error()}</p>
        </Show>
      </section>
      <Show when={shownPlugins().length}>
        <section class="lib-group">
          <h3>Plugins</h3>
          <p class="lib-hint">Loaded by the background service when it starts.</p>
          <For each={shownPlugins()}>
            {(plugin) => (
              <div class="lib-row static">
                <span class={`dot ${plugin.state.status === "active" ? "read" : "run"}`} />
                <span class="lib-name">{plugin.id}</span>
                <span class="lib-detail">{plugin.state.error ?? plugin.source.path ?? plugin.source.type}</span>
              </div>
            )}
          </For>
        </section>
      </Show>
    </>
  )
}
