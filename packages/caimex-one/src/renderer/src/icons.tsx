const PATHS = {
  chat: "M3 4.5h10v6.5H7.5L4.5 13.5V11H3z",
  work: "M4 2.5h5.5L12.5 5.5v8H4zM9.5 2.5v3h3M6 8.5h4.5M6 11h3",
  code: "M6 4.5 2.5 8 6 11.5M10 4.5 13.5 8 10 11.5",
  plus: "M8 3v10M3 8h10",
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.8 10.8 14 14",
  send: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
  stop: "M4.5 4.5h7v7h-7z",
  folder: "M2 4h4l1.5 1.5H14v7H2z",
  chevron: "M4 6l4 4 4-4",
  right: "M6 4l4 4-4 4",
  close: "M4 4l8 8M12 4l-8 8",
  attach: "M11.5 7 7.3 11.2a2.2 2.2 0 0 1-3.1-3.1l5-5a1.5 1.5 0 0 1 2.1 2.1L6.6 9.9",
  gear: "M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2",
  panel: "M2 3h12v10H2zM10 3v10",
  sidebar: "M2 3h12v10H2zM6 3v10",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  file: "M4 2h5.5L12.5 5v9H4zM9.5 2v3h3",
  copy: "M5.5 5.5h7v7.5h-7zM3.5 10.5V3h7",
  check: "M3.5 8.5 6.5 11.5 12.5 4.5",
  shield: "M8 2 3 4v4c0 3 2.2 5 5 6 2.8-1 5-3 5-6V4z",
  flag: "M4 14V2.5M4 3h7.5l-1.6 2.6L11.5 8.2H4",
  pause: "M5.5 3.5v9M10.5 3.5v9",
  play: "M5 3.5v9l7.5-4.5z",
  spark: "M8 1.8 9.4 6.6 14.2 8 9.4 9.4 8 14.2 6.6 9.4 1.8 8 6.6 6.6z",
  image: "M2.5 3h11v10h-11zM2.5 10.5l3.2-3.2 2.8 2.8 1.8-1.8 3.2 3.2M10.5 6.2h.01",
  brush: "M13.5 2.5 7 9M4.5 9.5c-1.5 0-2 1.3-2 2.5v1.5h1.5c1.2 0 2.5-.5 2.5-2a2 2 0 0 0-2-2z",
  brain:
    "M6 13.5V3a2 2 0 0 0-3.5 1.4A2.4 2.4 0 0 0 2.5 9 2.3 2.3 0 0 0 6 13.5zM10 13.5V3a2 2 0 0 1 3.5 1.4 2.4 2.4 0 0 1 0 4.6 2.3 2.3 0 0 1-3.5 4.5z",
  plug: "M6 2v3.5M10 2v3.5M4 5.5h8V8a4 4 0 0 1-8 0zM8 12v2.5",
  mic: "M8 1.8a2.3 2.3 0 0 0-2.3 2.3v3.5a2.3 2.3 0 0 0 4.6 0V4.1A2.3 2.3 0 0 0 8 1.8zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.3",
  person: "M8 8a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 8 8zM3 13.5c.6-2.3 2.5-3.5 5-3.5s4.4 1.2 5 3.5",
} as const

export type IconName = keyof typeof PATHS

export function Icon(props: { name: IconName; size?: number; class?: string }) {
  return (
    <svg
      class={props.class}
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill={props.name === "stop" ? "currentColor" : "none"}
      stroke="currentColor"
      stroke-width={props.name === "more" ? 2.2 : 1.4}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[props.name]} />
    </svg>
  )
}
