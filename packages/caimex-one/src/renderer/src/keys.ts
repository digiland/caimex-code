// Shortcut labels for the platform the app runs on. The UI writes them the Mac way
// (⌘N, ⌥Space, ⇧Return); on Windows and Linux the same keys are Ctrl, Alt, Shift and
// Enter, which is what the handlers already accept (metaKey || ctrlKey).

export const isMac = window.caimex.platform === "darwin"

const WORDS: [RegExp, string][] = [
  [/⌘ ?/g, "Ctrl+"],
  [/⌥ ?/g, "Alt+"],
  [/⇧ ?/g, "Shift+"],
  [/↵/g, "Enter"],
  [/\bReturn\b/g, "Enter"],
]

// "⌘⇧M" → "Ctrl+Shift+M", "⌥⌘↑" → "Ctrl+Alt+↑", "⌘ Return" → "Ctrl+Enter" off a Mac.
export function keys(label: string) {
  if (isMac) return label
  let text = label
  for (const [pattern, word] of WORDS) text = text.replace(pattern, word)
  // Ctrl before Alt, as Windows and Linux write it.
  return text.replace(/Alt\+Ctrl\+/g, "Ctrl+Alt+")
}

// The same for the words: "this Mac", "Finder" and "macOS" become what Windows and Linux
// call them. Text on macOS-only pages (Settings → Permissions) is left as it is.
const isWindows = window.caimex.platform === "win32"
const FILES = isWindows ? "File Explorer" : "Files"
const PLACES: [RegExp, string][] = [
  [/\bthis Mac\b/g, "this computer"],
  [/\bon the Mac\b/g, "on this computer"],
  [/\bin Finder\b/g, `in ${FILES}`],
  [/\bMatch macOS\b/g, isWindows ? "Match Windows" : "Match system"],
  [/\bthe Trash\b/g, isWindows ? "the Recycle Bin" : "the Trash"],
]
export function local(text: string) {
  if (isMac) return text
  let out = text
  for (const [pattern, word] of PLACES) out = out.replace(pattern, word)
  return out
}
