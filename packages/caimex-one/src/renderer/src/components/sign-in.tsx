import { createSignal, Match, onCleanup, Show, Switch } from "solid-js"
import { Icon } from "../icons"
import type { Workspace } from "../workspace"
import { local } from "../keys"

// Signing in to Caimex. Two forms, one flow (workspace.signIn):
// - "screen": the welcome shown over the whole window while signed out, until the
//   person signs in or picks "Not now";
// - "dialog": the same steps over the app, from the sidebar, Home or Settings.

const SIGN_UP = "https://caimex.ai"

// The app icon: the C with the Cassava AI mark, on navy (resources/brand).
export function CaimexMark(props: { size?: number }) {
  return (
    <svg
      class="caimex-mark"
      width={props.size ?? 56}
      height={props.size ?? 56}
      viewBox="100 100 824 824"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="caimex-mark-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#0a2a75" />
          <stop offset="1" stop-color="#001c5c" />
        </linearGradient>
      </defs>
      <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#caimex-mark-bg)" />
      <rect x="100.5" y="100.5" width="823" height="823" rx="186" fill="none" stroke="#fff" stroke-opacity=".1" />
      <path
        d="M 678 372 A 216 216 0 1 0 678 652"
        fill="none"
        stroke="#f5f6f8"
        stroke-width="96"
        stroke-linecap="round"
      />
      <g transform="translate(398.5 389) scale(.58)">
        <path fill="#f5f6f8" d="M67.28 212.25 163.57 128.82 113.95 0 0 295.83h227.9l-32.14-83.58z" />
        <path fill="#00f19c" d="m324.2 212.35-96.3 83.44 49.63 128.82 113.95-295.85H163.57l32.15 83.57z" />
      </g>
    </svg>
  )
}

// Seconds left on the code, ticking. The service reports epoch milliseconds; a value
// that looks like seconds is scaled so a different unit can't show a nonsense time.
function useCountdown(expires: () => number | undefined) {
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))
  return () => {
    const raw = expires()
    if (!raw) return undefined
    const at = raw < 1e12 ? raw * 1000 : raw
    const left = Math.max(0, Math.round((at - now()) / 1000))
    return left > 0 && left < 3600 ? left : undefined
  }
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`

function Steps(props: { ws: Workspace; onConnections: () => void; screen: boolean }) {
  const ws = props.ws
  const [copied, setCopied] = createSignal(false)
  const waiting = () => {
    const flow = ws.signInFlow()
    return flow?.stage === "waiting" ? flow : undefined
  }
  const failed = () => {
    const flow = ws.signInFlow()
    return flow?.stage === "failed" ? flow : undefined
  }
  const left = useCountdown(() => waiting()?.attempt.time.expires)
  const copy = (code: string) =>
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })

  return (
    <Switch>
      <Match when={!ws.signInFlow()}>
        <div class="signin-body" data-ui="signin-start">
          <h1>{props.screen ? "Welcome to Caimex One" : "Sign in to Caimex"}</h1>
          <p class="signin-lede">
            Chat, research, write and code with Caimex models. Sign in once and the caimex command line and Caimex Code
            are signed in too.
          </p>
          <ul class="signin-points">
            <li>
              <Icon name="spark" size={14} />
              Caimex models, images, web search and voice
            </li>
            <li>
              <Icon name="shield" size={14} />
              {local("Your chats, files and agents stay on this Mac")}
            </li>
            <li>
              <Icon name="globe" size={14} />
              You approve in your browser, no password here
            </li>
          </ul>
          <div class="signin-actions">
            <button
              class="button primary large"
              ref={(element) => queueMicrotask(() => element.focus())}
              onClick={() => void ws.signIn()}
            >
              Sign in with Caimex
            </button>
            <button class="button large" onClick={() => void window.caimex.openExternal(SIGN_UP)}>
              Create an account
            </button>
          </div>
          <div class="signin-alt">
            <button class="link-button" onClick={props.onConnections}>
              Use OpenAI, Anthropic or another account instead
            </button>
            <Show when={props.screen}>
              <span aria-hidden="true">·</span>
              <button class="link-button" onClick={() => ws.skipSignIn()}>
                Not now
              </button>
            </Show>
          </div>
        </div>
      </Match>

      <Match when={ws.signInFlow()?.stage === "starting"}>
        <div class="signin-body" data-ui="signin-starting" aria-live="polite">
          <h1>Getting a sign-in code…</h1>
          <p class="signin-lede">Asking Caimex for a one-time code.</p>
          <div class="signin-spinner" aria-hidden="true" />
          <div class="signin-actions">
            <button class="button large" onClick={() => ws.closeSignIn()}>
              Cancel
            </button>
          </div>
        </div>
      </Match>

      <Match when={waiting()}>
        {(flow) => (
          <div class="signin-body" data-ui="signin-waiting" aria-live="polite">
            <h1>Confirm in your browser</h1>
            <p class="signin-lede">
              A Caimex page has opened. Check that it shows this code, then approve. This window carries on by itself.
            </p>
            <Show when={flow().code}>
              {(code) => (
                <button class="signin-code" title="Copy the code" onClick={() => copy(code())}>
                  <span class="signin-code-text">{code()}</span>
                  <span class="signin-code-copy">
                    <Icon name={copied() ? "check" : "copy"} size={14} />
                    {copied() ? "Copied" : "Copy"}
                  </span>
                </button>
              )}
            </Show>
            <div class="signin-waiting">
              <span class="signin-dot" aria-hidden="true" />
              Waiting for approval
              <Show when={left()}>
                {(seconds) => <span class="signin-left">· code expires in {clock(seconds())}</span>}
              </Show>
            </div>
            <div class="signin-actions">
              <button class="button large" onClick={() => ws.reopenSignIn()}>
                <Icon name="expand" size={13} />
                Open the page again
              </button>
              <button class="button quiet large" onClick={() => ws.closeSignIn()}>
                Cancel
              </button>
            </div>
            <Show when={flow().site}>
              <p class="signin-note">
                On another device? Go to <span class="signin-site">{flow().site}</span> and enter the code.
              </p>
            </Show>
          </div>
        )}
      </Match>

      <Match when={ws.signInFlow()?.stage === "done"}>
        <div class="signin-body" data-ui="signin-done" aria-live="polite">
          <div class="signin-check">
            <Icon name="check" size={26} />
          </div>
          <h1>You're signed in</h1>
          <p class="signin-lede">
            <Show when={ws.account()?.label} fallback="Caimex is ready.">
              {(label) => <>Signed in as {label()}.</>}
            </Show>
          </p>
        </div>
      </Match>

      <Match when={failed()}>
        {(flow) => (
          <div class="signin-body" data-ui="signin-failed" aria-live="assertive">
            <h1>That didn't work</h1>
            <p class="signin-error">{flow().message}</p>
            <div class="signin-actions">
              <button class="button primary large" onClick={() => void ws.signIn()}>
                Try again
              </button>
              <button class="button quiet large" onClick={() => ws.closeSignIn()}>
                {props.screen ? "Back" : "Close"}
              </button>
            </div>
          </div>
        )}
      </Match>
    </Switch>
  )
}

export function SignInScreen(props: { ws: Workspace; onConnections: () => void }) {
  return (
    <div class="signin-screen drag" data-ui="signin-screen">
      <div class="signin-card nodrag">
        <CaimexMark size={64} />
        <Steps ws={props.ws} onConnections={props.onConnections} screen />
      </div>
      <p class="signin-foot nodrag">
        By signing in you agree to Caimex's terms.{" "}
        <button class="link-button" onClick={() => void window.caimex.openExternal(SIGN_UP)}>
          caimex.ai
        </button>
      </p>
    </div>
  )
}

export function SignInDialog(props: { ws: Workspace; onConnections: () => void }) {
  return (
    <div class="overlay" onMouseDown={() => props.ws.closeSignIn()}>
      <div
        class="dialog signin-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Sign in to Caimex"
        data-ui="signin-dialog"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button class="ghost signin-close" title="Close (Esc)" onClick={() => props.ws.closeSignIn()}>
          <Icon name="close" size={14} />
        </button>
        <CaimexMark size={48} />
        <Steps
          ws={props.ws}
          screen={false}
          onConnections={() => {
            props.ws.closeSignIn()
            props.onConnections()
          }}
        />
      </div>
    </div>
  )
}
