import { createSignal, For, Show } from "solid-js"
import type { PermissionReply, PermissionRequest, QuestionRequest } from "../api"
import { tidyPath } from "../format"
import { tierOf } from "./transcript"

const ACTIONS: Record<string, string> = {
  read: "Read a file",
  grep: "Search files",
  glob: "List files",
  bash: "Run a command",
  shell: "Run a command",
  edit: "Edit a file",
  write: "Write a file",
  external_directory: "Reach outside this folder",
  webfetch: "Open a web page",
  websearch: "Search the web",
}

// The run is parked until this is answered, so it sits right above the box where the
// person is already looking, and says exactly what would happen.
export function PermissionCard(props: {
  request: PermissionRequest
  home?: string
  onDecide: (decision: PermissionReply) => void
}) {
  const what = () => ACTIONS[props.request.action] ?? `Use ${props.request.action}`
  const command = () => {
    const metadata = props.request.metadata as { command?: string } | undefined
    return metadata?.command
  }
  return (
    <div class="ask">
      <div class="ask-title">
        <span class={`dot ${tierOf(props.request.action)}`} />
        {what()}?
      </div>
      <pre class="ask-what">
        {command() ?? props.request.resources.map((resource) => tidyPath(resource, props.home)).join("\n")}
      </pre>
      <div class="ask-actions">
        <button class="button primary" onClick={() => props.onDecide("once")}>
          Allow once
        </button>
        <Show when={props.request.save?.length}>
          <button
            class="button"
            title={`Stop asking for: ${props.request.save!.join(", ")}`}
            onClick={() => props.onDecide("always")}
          >
            Always allow
          </button>
        </Show>
        <button class="button quiet" onClick={() => props.onDecide("reject")}>
          Don't allow
        </button>
      </div>
    </div>
  )
}

export function QuestionCard(props: {
  request: QuestionRequest
  onAnswer: (answers: string[][]) => void
  onDismiss: () => void
}) {
  const [picked, setPicked] = createSignal<string[][]>(props.request.questions.map(() => []))
  const [typed, setTyped] = createSignal<string[]>(props.request.questions.map(() => ""))
  const single = () => props.request.questions.length === 1 && !props.request.questions[0].multiple

  function toggle(index: number, label: string) {
    const question = props.request.questions[index]
    const current = picked()[index]
    const next = question.multiple
      ? current.includes(label)
        ? current.filter((item) => item !== label)
        : [...current, label]
      : [label]
    const all = picked().map((item, position) => (position === index ? next : item))
    setPicked(all)
    // One question with one answer needs no second click.
    if (single()) props.onAnswer(all)
  }
  const answers = () =>
    picked().map((labels, index) => (typed()[index].trim() ? [...labels, typed()[index].trim()] : labels))
  const ready = () => answers().every((answer) => answer.length > 0)

  return (
    <div class="ask">
      <For each={props.request.questions}>
        {(question, index) => (
          <div class="ask-question">
            <div class="ask-title">{question.question}</div>
            <div class="ask-options">
              <For each={question.options}>
                {(option) => (
                  <button
                    class="option"
                    classList={{ chosen: picked()[index()].includes(option.label) }}
                    onClick={() => toggle(index(), option.label)}
                  >
                    <span class="option-label">{option.label}</span>
                    <Show when={option.description}>
                      <span class="option-detail">{option.description}</span>
                    </Show>
                  </button>
                )}
              </For>
            </div>
            <Show when={question.custom !== false}>
              <input
                class="field"
                placeholder={question.options.length ? "Or type your own answer" : "Type your answer"}
                value={typed()[index()]}
                onInput={(event) =>
                  setTyped(typed().map((item, position) => (position === index() ? event.currentTarget.value : item)))
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter" && ready()) props.onAnswer(answers())
                }}
              />
            </Show>
          </div>
        )}
      </For>
      <div class="ask-actions">
        <button class="button primary" disabled={!ready()} onClick={() => props.onAnswer(answers())}>
          Answer
        </button>
        <button class="button quiet" onClick={props.onDismiss}>
          Skip
        </button>
      </div>
    </div>
  )
}
