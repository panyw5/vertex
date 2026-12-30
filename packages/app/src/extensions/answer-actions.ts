import { createActionManager } from "./action-manager"
import type { AnswerAction, AnswerInvocation } from "./context"

type OpenOptions = Parameters<AnswerInvocation["panels"]["open"]>[1]
type RunInput = {
  scope: string
  extensionID: string
  id: string
  turnID: string
  sessionID: string
  directory: string
  text: string
  valid: () => boolean
  open: (id: string, options: OpenOptions) => void
}

function panelOptions(options: OpenOptions): OpenOptions | undefined {
  const key = options?.key
  const state = options?.state
  if (typeof key !== "string" || !key) return undefined
  if (state === undefined) return { key }
  if (state === null || typeof state !== "object") return undefined
  const proto = Object.getPrototypeOf(state)
  if (proto !== Object.prototype && proto !== null) return undefined
  const entries = Object.entries(state)
  if (entries.some(([, value]) => typeof value !== "string")) return undefined
  return { key, state: Object.fromEntries(entries) }
}

export function createAnswerActionManager() {
  const { define, remove, register, activationFailed, list, busy, cancel, run } = createActionManager<
    AnswerAction,
    "answerActions",
    { available: () => boolean; activate: () => Promise<void>; panelRegistered: (id: string) => boolean }
  >("answerActions", "Answer action")

  function runAnswer(input: RunInput) {
    const { scope, extensionID, id, directory, sessionID, turnID, text, valid, open } = input
    return run({ scope, key: turnID, extensionID, id, valid }, ({ action, signal, assertCurrent, manifest, hooks }) =>
      action.run({
        directory,
        sessionID,
        turnID,
        text,
        signal,
        panels: {
          async open(panelID, options) {
            assertCurrent()
            const checked = panelOptions(options)
            if (
              !checked ||
              !manifest.contributes.panels?.some((panel) => panel.id === panelID) ||
              !hooks.panelRegistered(panelID)
            ) {
              const error = new Error("Invalid or unregistered extension panel")
              error.name = "InvalidPanelError"
              throw error
            }
            assertCurrent()
            open(panelID, checked)
          },
        },
      }),
    )
  }

  return {
    define,
    remove,
    register,
    activationFailed,
    answerActions: list,
    answerBusy: (scope: string, turnID: string, extensionID: string, id: string) =>
      busy({ scope, key: turnID, extensionID, id }),
    cancelAnswers: (scope: string, turnID?: string) =>
      cancel((call) => call.scope === scope && (turnID === undefined || call.key === turnID)),
    cancelAll: () => cancel(() => true),
    runAnswer,
  }
}

export const answerActionManager = createAnswerActionManager()
export const { answerActions, answerBusy, cancelAnswers, runAnswer } = answerActionManager
