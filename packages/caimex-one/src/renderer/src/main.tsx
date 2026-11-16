import { render } from "solid-js/web"
import { App } from "./app"
import { followThemes } from "./themes"
import "./styles.css"

void followThemes()
render(() => <App />, document.getElementById("root")!)
