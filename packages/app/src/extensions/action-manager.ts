import { createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import type {
  AnswerActionDeclaration,
  ComposerActionDeclaration,
  ExtensionInfo,
  MenuDeclaration,
} from "./types"

type ContributionDeclarationMap = {
  answerActions: AnswerActionDeclaration
  composerActions: ComposerActionDeclaration
  menus: MenuDeclaration
}
type ActionContribution = keyof ContributionDeclarationMap
type Target = { scope: string; extensionID: string; id: string; key?: string }
type Registration<A> = { action: A; valid: () => boolean; disposed: boolean }
type Hooks = {
  available: () => boolean
  activate: () => Promise<void>
}
type Invocation = Target & {
  invocationKey: string
  controller: AbortController
}

const busyKey = ({ scope, key, extensionID, id }: Target) => JSON.stringify([scope, key, extensionID, id])

export function createActionManager<
  A extends { id: string; run: unknown },
  C extends ActionContribution = ActionContribution,
  H extends Hooks = Hooks,
>(contribution: C, label: "Answer action" | "Composer action" | "Menu action") {
  type Declaration = ContributionDeclarationMap[C]
  type ActionEntry = Declaration & { extensionID: string }
  type Definition = { manifest: ExtensionInfo; registrations: Map<string, Registration<A>>; hooks: H }
  const name = label.toLowerCase()
  const abortError = () => new DOMException(`${label} is no longer current`, "AbortError")
  const definitions = new Map<string, Definition>()
  const invocations = new Map<string, Invocation>()
  const [revision, setRevision] = createSignal(0)
  const [busy, setBusy] = createStore<Record<string, true | undefined>>({})
  const changed = () => setRevision((value) => value + 1)
  const declaredEntries = (manifest: ExtensionInfo): Declaration[] =>
    (manifest.contributes[contribution] as Declaration[] | undefined) ?? []

  function finish(call: Invocation) {
    if (invocations.get(call.invocationKey) !== call) return
    invocations.delete(call.invocationKey)
    setBusy(call.invocationKey, undefined)
  }

  function cancel(matches: (call: Target) => boolean) {
    // Snapshot: abort listeners can synchronously cause another invocation.
    for (const call of [...invocations.values()].filter(matches)) {
      finish(call)
      call.controller.abort(abortError())
    }
  }

  function define(manifest: ExtensionInfo, hooks: H) {
    remove(manifest.id)
    definitions.set(manifest.id, { manifest, registrations: new Map(), hooks })
    changed()
  }

  function remove(extensionID: string) {
    if (!definitions.delete(extensionID)) return
    cancel((call) => call.extensionID === extensionID)
    changed()
  }

  function register(extensionID: string, action: A, valid: () => boolean) {
    const definition = definitions.get(extensionID)
    const id = action.id
    if (!definition || !declaredEntries(definition.manifest).some((entry) => entry.id === id)) {
      throw new Error(`Extension registered undeclared ${name}: ${id}`)
    }
    const previous = definition.registrations.get(id)
    if (previous?.valid() && !previous.disposed) throw new Error(`Duplicate ${name}: ${extensionID}/${id}`)
    if (typeof action.run !== "function") throw new Error(`Invalid ${name} handler: ${extensionID}/${id}`)
    const entry = { action, valid, disposed: false }
    definition.registrations.set(id, entry)
    changed()
    return () => {
      if (definition.registrations.get(id) !== entry || entry.disposed) return
      entry.disposed = true
      // Rollback of a failed activation must preserve the original error for
      // callers waiting for activation. Explicit disposal revokes the action.
      if (valid()) cancel((call) => call.extensionID === extensionID && call.id === id)
      changed()
    }
  }

  function activationFailed(extensionID: string) {
    const registrations = definitions.get(extensionID)?.registrations
    if (!registrations) return
    for (const [id, entry] of registrations) if (!entry.valid()) registrations.delete(id)
    changed()
  }

  function listEntries(): Array<{ manifest: ExtensionInfo; entry: Declaration }> {
    revision()
    return [...definitions.keys()].sort().flatMap((extensionID) => {
      const definition = definitions.get(extensionID)!
      if (!definition.hooks.available()) return []
      return declaredEntries(definition.manifest).flatMap((entry) => {
        if (definition.registrations.get(entry.id)?.disposed) return []
        return [{ manifest: definition.manifest, entry }]
      })
    })
  }

  function list(): ActionEntry[] {
    return listEntries().map(({ manifest, entry }) => ({ ...entry, extensionID: manifest.id }))
  }

  async function run(
    target: Target & { valid: () => boolean },
    invoke: (input: {
      action: A
      signal: AbortSignal
      assertCurrent: () => void
      manifest: ExtensionInfo
      hooks: H
    }) => void | Promise<void>,
  ) {
    const { scope, key, extensionID, id, valid } = target
    const invocationKey = busyKey(target)
    if (invocations.has(invocationKey)) return
    const definition = definitions.get(extensionID)
    if (!definition?.hooks.available() || !valid()) throw abortError()
    if (!declaredEntries(definition.manifest).some((entry) => entry.id === id)) {
      throw new Error(`Undeclared ${name}: ${extensionID}/${id}`)
    }
    if (definition.registrations.get(id)?.disposed) throw abortError()

    const controller = new AbortController()
    const signal = controller.signal
    const call: Invocation = { invocationKey, scope, key, extensionID, id, controller }
    const current = () =>
      invocations.get(invocationKey) === call &&
      definitions.get(extensionID) === definition &&
      definition.hooks.available() &&
      valid()
    const assertCurrent = () => {
      if (!current()) throw abortError()
    }

    const execute = async () => {
      assertCurrent()
      await definition.hooks.activate()
      assertCurrent()
      const entry = definition.registrations.get(id)
      if (!entry || entry.disposed || !entry.valid()) throw new Error(`Missing ${name} handler: ${extensionID}/${id}`)
      let running = true
      try {
        const result = invoke({
          action: entry.action,
          signal,
          manifest: definition.manifest,
          hooks: definition.hooks,
          assertCurrent() {
            if (!running) throw abortError()
            assertCurrent()
            if (entry.disposed || !entry.valid() || definition.registrations.get(id) !== entry) throw abortError()
          },
        })
        if (result) await result
      } finally {
        running = false
      }
    }

    const { promise: aborted, reject } = Promise.withResolvers<never>()
    const onAbort = () => reject(signal.reason)
    signal.addEventListener("abort", onAbort, { once: true })
    invocations.set(invocationKey, call)
    setBusy(invocationKey, true)
    try {
      await Promise.race([aborted, execute()])
      assertCurrent()
    } catch (error) {
      if (!current()) throw abortError()
      throw error
    } finally {
      signal.removeEventListener("abort", onAbort)
      finish(call)
    }
  }

  return {
    define,
    remove,
    register,
    activationFailed,
    list,
    listEntries,
    busy: (target: Target) => busy[busyKey(target)] === true,
    cancel,
    run,
  }
}
