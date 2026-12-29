import { expect, mock, test } from "bun:test"
import { createComputed, createMemo, createRoot, getOwner } from "solid-js"
import { isServer } from "solid-js/web"
import { ExtensionActivationManager } from "./activation"
import { createComposerActionManager } from "./composer-actions"
import type { ComposerInvocation, WebExtensionContext } from "./context"
import type { Disposable, ExtensionInfo } from "./types"

const extensionID = "acme.writer"
const id = "insert"
const scope = "server/project/new"
const abort = { name: "AbortError" }

function fixture(activate: (ctx: WebExtensionContext) => unknown) {
  const actions = createComposerActionManager()
  const manifest: ExtensionInfo = {
    id: extensionID,
    version: "1.0.0",
    displayName: "Writer",
    enabled: true,
    state: "ready",
    activation: [],
    contributes: { composerActions: [{ id, title: "Insert snippet", icon: "plus" }] },
    web: { base: "http://localhost/assets/", entry: "index.js", styles: [], apiVersion: 1 },
  }
  const importModule = mock(async () => ({ default: { id: extensionID, apiVersion: 1, activate } }))
  const noop = () => {}
  return createRoot((dispose) => {
    const manager = new ExtensionActivationManager({
      hostOwner: getOwner()!,
      importModule,
      addStyle: async () => noop,
      registerViewer: () => noop,
      registerToolRenderer: () => noop,
      registerPanel: () => noop,
      registerCommand: () => noop,
      registerCompletion: () => noop,
      registerComposerAction: (item, action, valid) => actions.register(item.id, action, valid),
      onActivationFailed: actions.activationFailed,
      callRpc: async () => undefined,
      listenEvents: () => noop,
      readSetting: () => undefined,
      updateSettings: async () => {},
    })
    actions.define(manifest, { available: () => true, activate: () => manager.activate(manifest) })
    const insertText = mock<(text: string) => void>()
    const busy = () => actions.composerBusy(scope, extensionID, id)
    const run = (input?: Partial<Parameters<typeof actions.runComposer>[0]>) =>
      actions.runComposer({
        scope,
        extensionID,
        id,
        directory: "/project",
        sessionID: undefined,
        valid: () => true,
        insertText,
        ...input,
      })
    const unload = () => {
      actions.remove(extensionID)
      return manager.deactivate(extensionID)
    }
    const close = async () => {
      await unload()
      dispose()
    }
    return { actions, run, busy, importModule, insertText, unload, close }
  })
}

test("lists manifest metadata lazily; deduplicates within a scope and shares activation across scopes", async () => {
  const gate = Promise.withResolvers<void>()
  const run = mock(({ composer, sessionID }: ComposerInvocation) => composer.insertText(sessionID ?? "new"))
  const host = fixture(async (ctx) => {
    await gate.promise
    ctx.composerActions!.register({ id, run })
  })
  expect(host.actions.composerActions()).toEqual([{ extensionID, id, title: "Insert snippet", icon: "plus" }])
  expect(host.importModule).not.toHaveBeenCalled()
  const seen: boolean[] = []
  const stop = createRoot((dispose) => {
    createComputed(() => seen.push(host.busy()))
    return dispose
  })
  const first = host.run()
  await host.run()
  const other = host.run({ scope: "other", sessionID: "existing" })
  expect(host.busy()).toBe(true)
  gate.resolve()
  await Promise.all([first, other])
  expect(host.importModule).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenCalledTimes(2)
  expect(run.mock.calls[0][0].directory).toBe("/project")
  expect(host.insertText.mock.calls.flat().sort()).toEqual(["existing", "new"])
  expect(host.busy()).toBe(false)
  if (!isServer) expect(seen).toEqual([false, true, false])
  stop()
  await host.close()
})

test("allows one write, survives its own draft version change, and revokes retained handles", async () => {
  let current = true
  let saved!: ComposerInvocation["composer"]
  const host = fixture((ctx) => {
    ctx.composerActions!.register({
      id,
      async run({ composer }) {
        saved = composer
        await composer.insertText(" first\nsecond ")
        await expect(composer.insertText("duplicate")).rejects.toThrow("only once")
      },
    })
  })
  await host.run({
    valid: () => current,
    insertText(text) {
      host.insertText(text)
      current = false
    },
  })
  await expect(saved.insertText("late")).rejects.toMatchObject(abort)
  expect(host.insertText.mock.calls).toEqual([[" first\nsecond "]])
  await host.close()
})

test("rejects stale writes after an await and propagates insertion failures", async () => {
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  let valid = true
  const host = fixture((ctx) => {
    ctx.composerActions!.register({
      id,
      async run({ composer }) {
        started.resolve()
        await gate.promise
        await composer.insertText("snippet")
      },
    })
  })
  const first = host.run({ valid: () => valid })
  await started.promise
  valid = false
  gate.resolve()
  await expect(first).rejects.toMatchObject(abort)
  expect(host.insertText).not.toHaveBeenCalled()
  const error = new Error("editor rejected write")
  await expect(
    host.run({
      insertText() {
        throw error
      },
    }),
  ).rejects.toBe(error)
  expect(host.busy()).toBe(false)
  await host.close()
})

test("scope cancellation during activation does not cancel a different scope", async () => {
  const gate = Promise.withResolvers<void>()
  const host = fixture(async (ctx) => {
    await gate.promise
    ctx.composerActions!.register({ id, run: ({ composer }) => composer.insertText("other") })
  })
  const first = host.run()
  const other = host.run({ scope: "other" })
  host.actions.cancelComposers(scope)
  await expect(first).rejects.toMatchObject(abort)
  expect(host.busy()).toBe(false)
  expect(host.actions.composerBusy("other", extensionID, id)).toBe(true)
  gate.resolve()
  await other
  expect(host.insertText.mock.calls).toEqual([["other"]])
  await host.close()
})

test.each(["dispose", "disable"] as const)("%s revokes an in-flight write and updates the listing", async (mode) => {
  const started = Promise.withResolvers<ComposerInvocation>()
  const release = Promise.withResolvers<void>()
  let registration!: Disposable
  let context!: WebExtensionContext
  const host = fixture((ctx) => {
    context = ctx
    registration = ctx.composerActions!.register({
      id,
      run(input) {
        started.resolve(input)
        return release.promise
      },
    })
  })
  const seen: number[] = []
  const stop = createRoot((dispose) => {
    const count = createMemo(() => host.actions.composerActions().length)
    createComputed(() => seen.push(count()))
    return dispose
  })
  const pending = host.run()
  const input = await started.promise
  const rejected = pending.catch((error: unknown) => error)
  if (mode === "dispose") registration.dispose()
  else {
    await host.unload()
    expect(() => context.composerActions!.register({ id, run() {} })).toThrow("stale")
  }
  expect(input.signal.aborted).toBe(true)
  expect(host.busy()).toBe(false)
  expect(host.actions.composerActions()).toEqual([])
  if (!isServer) expect(seen).toEqual([1, 0])
  expect(await rejected).toMatchObject(abort)
  await expect(input.composer.insertText("late")).rejects.toMatchObject(abort)
  release.resolve()
  expect(host.insertText).not.toHaveBeenCalled()
  stop()
  await host.close()
})

test("validates registrations and rolls back a failed activation for retry", async () => {
  const error = new Error("activation failed")
  let attempts = 0
  const host = fixture((ctx) => {
    const actions = ctx.composerActions!
    const action = { id, run: ({ composer }: ComposerInvocation) => composer.insertText("retry") }
    expect(() => actions.register({ ...action, id: "foreign" })).toThrow("undeclared composer action")
    actions.register(action)
    expect(() => actions.register(action)).toThrow("Duplicate composer action")
    if (++attempts === 1) throw error
  })
  await expect(host.run({ id: "foreign" })).rejects.toThrow("Undeclared composer action")
  expect(host.importModule).not.toHaveBeenCalled()
  await expect(host.run()).rejects.toBe(error)
  expect(host.actions.composerActions()).toHaveLength(1)
  expect(host.busy()).toBe(false)
  await host.run()
  expect(host.insertText.mock.calls).toEqual([["retry"]])
  await host.close()
})

test("a declared action without a handler reports the failure to the caller", async () => {
  const host = fixture(() => {})
  await expect(host.run()).rejects.toThrow("Missing composer action handler")
  expect(host.busy()).toBe(false)
  await host.close()
})
