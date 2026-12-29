import { createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import type { ExtensionInfo } from "./types"

type ActionEntry = { extensionID: string; id: string; title: string; icon?: string }
type Target = { scope: string; extensionID: string; id: string; turnID?: string }
type Registration<A> = { action: A; valid: () => boolean; disposed: boolean }
type Hooks = {
  available: () => boolean
  activate: () => Promise<void>
}
type Invocation = Target & {
  key: string
  controller: AbortController
}

const busyKey = ({ scope, turnID, extensionID, id }: Target) => JSON.stringify([scope, turnID, extensionID, id])

export function createActionManager<A extends { id: string; run: unknown }, H extends Hooks = Hooks>(
  contribution: "answerActions" | "composerActions",
  label: "Answer action" | "Composer action",
) {
  type Definition = { manifest: ExtensionInfo; registrations: Map<string, Registration<A>>; hooks: H }
  const name = label.toLowerCase()
  const abortError = () => new DOMException(`${label} is no longer current`, "AbortError")
  const definitions = new Map<string, Definition>()
  const invocations = new Map<string, Invocation>()
  const [revision, setRevision] = createSignal(0)
  const [busy, setBusy] = createStore<Record<string, true | undefined>>({})
  const changed = () => setRevision((value) => value + 1)

  function finish(call: Invocation) {
    if (invocations.get(call.key) !== call) return
    invocations.delete(call.key)
    setBusy(call.key, undefined)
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
    if (!definition?.manifest.contributes[contribution]?.some((entry) => entry.id === id)) {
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

  function list(): ActionEntry[] {
    revision()
    return [...definitions.keys()].sort().flatMap((extensionID) => {
      const definition = definitions.get(extensionID)!
      if (!definition.hooks.available()) return []
      return (definition.manifest.contributes[contribution] ?? []).flatMap((entry) => {
        if (definition.registrations.get(entry.id)?.disposed) return []
        return [{ ...entry, extensionID }]
      })
    })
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
    const { scope, turnID, extensionID, id, valid } = target
    const key = busyKey(target)
    if (invocations.has(key)) return
    const definition = definitions.get(extensionID)
    if (!definition?.hooks.available() || !valid()) throw abortError()
    if (!definition.manifest.contributes[contribution]?.some((entry) => entry.id === id)) {
      throw new Error(`Undeclared ${name}: ${extensionID}/${id}`)
    }
    if (definition.registrations.get(id)?.disposed) throw abortError()

    const controller = new AbortController()
    const signal = controller.signal
    const call = { key, scope, turnID, extensionID, id, controller }
    const current = () =>
      invocations.get(key) === call &&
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
    invocations.set(key, call)
    setBusy(key, true)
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
    busy: (target: Target) => busy[busyKey(target)] === true,
    cancel,
    run,
  }
}
