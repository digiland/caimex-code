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
else render(() => <App />, document.getElementById("root")!)
