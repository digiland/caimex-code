// Caimex: /opencode-free turns OpenCode Zen's free models on or off. They stay hidden in this
// build until someone opts in here, and the opt-in comes with a warning, because their requests
// go straight to opencode.ai instead of through the Caimex gateway. The switch is the opt-in-only
// `opencode_free_models` flag in the global config; the service reloads its models when it changes.
import { Plugin } from "@opencode/plugin/tui"

const FLAG = "opencode_free_models"

export const warning = [
  "These are OpenCode's models, not Caimex models.",
  "",
  "Your prompts, code and files go directly to OpenCode (opencode.ai), not through the Caimex gateway. " +
    "Caimex can't see, control or guarantee how that data is stored, retained or used, including for training. " +
    "Caimex sign-in, billing and usage limits don't apply to them.",
  "",
  "Don't use them for code or data you aren't allowed to share outside Caimex.",
].join("\n")

export default Plugin.define({
  id: "caimex.opencode-free",
  setup(context) {
    const enabled = async () => {
      const result = await context.client.experimental.flag.get()
      return result.data[FLAG] === true
    }
    const set = (value: boolean) => context.client.experimental.config.update({ experimental: { opencode_free_models: value || null } })

    const run = async () => {
      try {
        if (await enabled()) {
          const off = await context.ui.dialog.confirm({
            title: "Turn off OpenCode free models?",
            message: "OpenCode's free models are on. Turning them off leaves Caimex models only.",
            label: { confirm: "Turn off", cancel: "Keep on" },
          })
          if (!off) return
          await set(false)
          context.ui.toast.show({ variant: "success", message: "OpenCode free models are off." })
          return
        }
        const on = await context.ui.dialog.confirm({
          title: "Use OpenCode free models?",
          message: warning,
          label: { confirm: "I understand, turn on", cancel: "Cancel" },
        })
        if (!on) return
        await set(true)
        context.ui.toast.show({
          variant: "warning",
          title: "OpenCode free models are on",
          message: "They aren't Caimex models, and their data doesn't go through Caimex. Run /opencode-free to turn them off.",
          duration: 10_000,
        })
      } catch (error) {
        context.ui.toast.show({
          variant: "error",
          message: `Couldn't change OpenCode free models: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }

    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "caimex.opencode-free",
              title: "OpenCode free models (not Caimex)",
              group: "System",
              slash: { name: "opencode-free" },
              palette: true,
              run() {
                void run()
              },
            },
          ],
        }))
        return null
      },
    })
  },
})
