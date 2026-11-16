import type { Api, Command } from "./api"
import type { Suggestion } from "./components/composer"

export function parseCommand(text: string) {
  const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return match ? { name: match[1].toLowerCase(), args: (match[2] ?? "").trim() } : undefined
}

// Commands are prompt templates: $ARGUMENTS is everything after the name, $1, $2… the
// individual words.
function expand(template: string, args: string) {
  const words = args.split(/\s+/).filter(Boolean)
  return template.replaceAll("$ARGUMENTS", args).replace(/\$(\d+)/g, (_, n: string) => words[Number(n) - 1] ?? "")
}

export function createCommands(api: () => Api) {
  // A folder's commands rarely change, so keep them briefly. A folder the daemon has just
  // opened answers before its plugins finish loading, so an empty answer isn't kept.
  const cache = new Map<string, { at: number; value: Promise<Command[]> }>()
  const list = (directory: string) => {
    const found = cache.get(directory)
    if (found && Date.now() - found.at < 60_000) return found.value
    const value = api()
      .commands(directory)
      .then((commands) => {
        if (!commands.length) cache.delete(directory)
        return commands
      })
      .catch(() => {
        cache.delete(directory)
        return [] as Command[]
      })
    cache.set(directory, { at: Date.now(), value })
    return value
  }

  // "/research solar tariffs" becomes the command's full prompt, and names the role the
  // command wants doing it. Anything that isn't a known command is sent as typed.
  async function resolve(text: string, directory: string | undefined) {
    const parsed = parseCommand(text)
    if (!parsed || !directory) return { text }
    const command = (await list(directory)).find((item) => item.name === parsed.name)
    if (!command) return { text }
    return { text: expand(command.template, parsed.args), agent: command.agent, title: text }
  }

  const suggest =
    (directory: () => string | undefined) =>
    async (kind: "mention" | "command", query: string): Promise<Suggestion[]> => {
      const folder = directory()
      if (!folder) return []
      if (kind === "command")
        return [
          // Handled by the app itself (see goals.ts), ahead of the folder's own commands.
          { name: "goal", description: "Keep working toward something until it is done", template: "" },
          { name: "btw", description: "Ask on the side, without interrupting this thread", template: "" },
          ...(await list(folder)),
        ]
          .filter((command) => command.name.startsWith(query.toLowerCase()))
          .map((command) => ({
            label: `/${command.name}`,
            detail: command.description ?? command.template.split("\n")[0].slice(0, 80),
            insert: `/${command.name}`,
          }))
      // A trailing slash means "show this folder"; otherwise find by name.
      const entries = query.endsWith("/")
        ? await api().listDir(folder, query.slice(0, -1))
        : await api().findFiles(folder, query, 12)
      return entries.slice(0, 12).map((entry) => ({
        label: entry.path,
        detail: entry.type === "directory" ? "folder" : undefined,
        insert: `@${entry.path}`,
      }))
    }

  return { resolve, suggest }
}
