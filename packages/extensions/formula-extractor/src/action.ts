import type { ExtensionContext } from "@opencode-ai/extension-kit/web"
import { actionID, panelID, rpc } from "./contract"

export function registerAnswerAction(context: Pick<ExtensionContext, "answerActions" | "rpc">) {
  const call = rpc.bind(context.rpc)
  return context.answerActions?.register({
    id: actionID,
    async run({ sessionID, turnID, text, directory, signal, panels }) {
      signal.throwIfAborted()
      const result = await call("extractFormulas", { sessionID, turnID, text }, { directory, signal })
      signal.throwIfAborted()
      await panels.open(panelID, { key: turnID, state: { resultID: result.id } })
    },
  })
}
