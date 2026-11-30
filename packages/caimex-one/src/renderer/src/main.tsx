import { ErrorBoundary } from "solid-js"
import { render } from "solid-js/web"
import { App } from "./app"
import { Hud } from "./components/hud"
import { followThemes } from "./themes"
import "./styles.css"

// Which platform, for the few styles that differ: macOS draws its window buttons over
// the page (hiddenInset), Windows and Linux draw a title bar above it (styles.css).
document.documentElement.dataset.platform = window.caimex.platform
void followThemes()
// The dictation overlay is this same page in a small window of its own (main/dictation.ts).
if (location.hash === "#hud") render(() => <Hud />, document.getElementById("root")!)
else
  render(
    () => (
      // A bug that throws while drawing would otherwise leave an empty window. Threads,
      // files and settings live in the service and on disk, so reloading loses nothing.
      <ErrorBoundary fallback={(error) => <Crashed error={error} />}>
        <App />
      </ErrorBoundary>
    ),
    document.getElementById("root")!,
  )

function Crashed(props: { error: unknown }) {
  const detail = () => (props.error instanceof Error ? props.error.message : String(props.error))
  return (
    <div class="boot drag">
      <div class="boot-problem nodrag" role="alert">
        <h2>Something went wrong in Caimex One</h2>
        <p>
          The window hit an error and stopped drawing. Your threads and files are safe; reloading brings everything
          back.
        </p>
        <p class="boot-detail">{detail()}</p>
        <button class="button primary" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    </div>
  )
}
