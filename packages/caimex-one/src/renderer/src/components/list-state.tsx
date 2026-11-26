import { For } from "solid-js"

// The states every list in the app shares, so loading, failing and coming up empty look
// and read the same wherever they happen. A list that has content shows it; these are
// only for the moments it doesn't.

// Grey rows (or tiles) where the content will be, instead of a word like "Loading…".
export function Placeholder(props: { rows?: number; tiles?: boolean; label?: string }) {
  return (
    <div
      class="placeholder"
      classList={{ tiles: !!props.tiles }}
      role="status"
      aria-label={props.label ?? "Loading"}
    >
      <For each={Array.from({ length: props.rows ?? (props.tiles ? 8 : 4) })}>
        {(_, index) => (
          <span class="placeholder-item" style={{ "--width": `${[72, 58, 84, 64][index() % 4]}%` }} />
        )}
      </For>
    </div>
  )
}

// What failed, in plain words, and the one thing to do about it.
export function Failed(props: { what: string; onRetry?: () => void }) {
  return (
    <div class="list-failed" role="alert">
      <p>{props.what}</p>
      {props.onRetry && (
        <button class="button" onClick={props.onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}
