import { render } from "solid-js/web"
import { App } from "./app"
import { Hud } from "./components/hud"
import { followThemes } from "./themes"
import "./styles.css"

void followThemes()
// The dictation overlay is this same page in a small window of its own (main/dictation.ts).
if (location.hash === "#hud") render(() => <Hud />, document.getElementById("root")!)
else render(() => <App />, document.getElementById("root")!)
