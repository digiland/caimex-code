import { createSignal, Match, Show, Switch } from "solid-js"
import { GOAL_ROUNDS, type Goal } from "../goals"
import { Icon } from "../icons"

const STATES: Record<Goal["state"], string> = {
  active: "Working toward",
  paused: "Goal paused",
  blocked: "Goal blocked",
  done: "Goal reached",
}

// The thread's standing objective, where the person is already looking. It says what
// the agent is working toward, why it stopped if it did, and offers the one thing that
// makes sense next.
export function GoalBar(props: {
  goal: Goal
  onPause: () => void
  onResume: () => void
  onClear: () => void
  onEdit: (objective: string) => void
}) {
  const [editing, setEditing] = createSignal(false)
  return (
    <div class="goal" classList={{ [props.goal.state]: true }}>
      <Icon name="flag" size={14} />
      <div class="goal-text">
        <span class="goal-state">
          {STATES[props.goal.state]}
          <Show when={props.goal.state === "active" && props.goal.rounds > 0}>
            {" "}
            (round {props.goal.rounds + 1} of {GOAL_ROUNDS + 1})
          </Show>
        </span>
        <Show
          when={!editing()}
          fallback={
            <input
              class="field"
              value={props.goal.objective}
              ref={(element) => queueMicrotask(() => element.select())}
              onBlur={() => setEditing(false)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setEditing(false)
                if (event.key !== "Enter") return
                const objective = event.currentTarget.value.trim()
                setEditing(false)
                if (objective && objective !== props.goal.objective) props.onEdit(objective)
              }}
            />
          }
        >
          <button class="goal-objective" title="Change the goal" onClick={() => setEditing(true)}>
            {props.goal.objective}
          </button>
        </Show>
        <Show when={props.goal.note && props.goal.state !== "active"}>
          <span class="goal-note">{props.goal.note}</span>
        </Show>
      </div>
      <Switch>
        <Match when={props.goal.state === "active"}>
          <button class="ghost" title="Pause: finish this step, then wait" onClick={props.onPause}>
            <Icon name="pause" size={13} />
            Pause
          </button>
        </Match>
        <Match when={props.goal.state === "paused" || props.goal.state === "blocked"}>
          <button class="ghost" title="Carry on with the goal" onClick={props.onResume}>
            <Icon name="play" size={12} />
            Resume
          </button>
        </Match>
      </Switch>
      <button class="ghost" title={props.goal.state === "done" ? "Dismiss" : "Drop the goal"} onClick={props.onClear}>
        <Icon name="close" size={12} />
      </button>
    </div>
  )
}
