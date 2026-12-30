import { createActionManager } from "./action-manager"
import type { ComposerAction } from "./context"

type RunInput = {
  scope: string
  extensionID: string
  id: string
  directory: string
  sessionID: string | undefined
  valid: () => boolean
  insertText: (text: string) => void
}

export function createComposerActionManager() {
  const { define, remove, register, activationFailed, list, busy, cancel, run } = createActionManager<
    ComposerAction,
    "composerActions"
  >("composerActions", "Composer action")

  function runComposer({ scope, extensionID, id, directory, sessionID, valid, insertText }: RunInput) {
    let used = false
    // A successful write can itself invalidate the caller's draft snapshot.
    // Host lifecycle checks still apply after the capability is consumed.
    return run({ scope, extensionID, id, valid: () => used || valid() }, ({ action, signal, assertCurrent }) =>
      action.run({
        directory,
        sessionID,
        signal,
        composer: {
          async insertText(text) {
            assertCurrent()
            if (used) throw new Error("Composer action may insert text only once")
            if (typeof text !== "string") throw new TypeError("Composer action text must be a string")
            insertText(text)
            used = true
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
    composerActions: list,
    composerBusy: (scope: string, extensionID: string, id: string) => busy({ scope, extensionID, id }),
    cancelComposers: (scope: string) => cancel((call) => call.scope === scope),
    cancelAll: () => cancel(() => true),
    runComposer,
  }
}

export const composerActionManager = createComposerActionManager()
export const { composerActions, composerBusy, cancelComposers, runComposer } = composerActionManager
