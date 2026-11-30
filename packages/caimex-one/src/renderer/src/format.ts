export function relativeTime(ms: number, now = Date.now()) {
  const seconds = Math.max(0, (now - ms) / 1000)
  if (seconds < 60) return "now"
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d`
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

// The same, for a sentence: "just now", "5 min ago", "3 h ago", "2 days ago", "14 Nov".
export function ago(ms: number, now = Date.now()) {
  const seconds = Math.max(0, (now - ms) / 1000)
  if (seconds < 60) return "just now"
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`
  if (seconds < 7 * 86400) {
    const days = Math.floor(seconds / 86400)
    return days === 1 ? "yesterday" : `${days} days ago`
  }
  return `on ${new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
}

export function folderName(directory: string) {
  return directory.split("/").filter(Boolean).at(-1) ?? directory
}

// A path as a person would say it: relative to the folder being worked in when it is
// inside it, and with home as ~ otherwise.
export function tidyPath(path: string, home: string | undefined, base?: string) {
  if (base && path.startsWith(base + "/")) return path.slice(base.length + 1)
  return home && path.startsWith(home) ? "~" + path.slice(home.length) : path
}

export function compact(value: number) {
  if (value < 1000) return String(value)
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`
  return `${(value / 1_000_000).toFixed(1)}M`
}

export function duration(ms: number) {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d`
}

export function money(value: number) {
  if (!value) return "$0"
  return value < 0.01 ? "<$0.01" : `$${value.toFixed(2)}`
}

export function firstLine(text: string, max = 64) {
  const line = text.trim().split("\n")[0] ?? ""
  return line.length > max ? line.slice(0, max - 1).trimEnd() + "…" : line
}

// Every word of the query appears somewhere, in any order.
export function matches(haystack: string, query: string) {
  const text = haystack.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word))
}
