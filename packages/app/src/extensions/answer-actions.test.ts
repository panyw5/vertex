import { expect, mock, test } from "bun:test"
import { createComputed, createRoot, getOwner } from "solid-js"
import { isServer } from "solid-js/web"
import { createAnswerActionManager } from "./answer-actions"
import { ExtensionActivationManager } from "./activation"
import type { AnswerInvocation, WebExtensionContext } from "./context"
import type { ExtensionInfo } from "./types"

const extensionID = "acme.formulas"
const id = "extract"
const scope = "server/project/session"
const turnID = "turn-1"

function fixture(activate: (ctx: WebExtensionContext) => unknown) {
  const answers = createAnswerActionManager()
  const manifest: ExtensionInfo = {
    id: extensionID,
    version: "1.0.0",
    displayName: "Formulas",
    enabled: true,
    state: "ready",
    activation: [],
    contributes: { answerActions: [{ id, title: "Extract" }], panels: [{ id: "formulas", title: "Formulas" }] },
    web: { base: "http://localhost/assets/", entry: "index.js", styles: [], apiVersion: 1 },
  }
  const panels = new Map<string, () => boolean>()
  const importModule = mock(async () => ({ default: { id: extensionID, apiVersion: 1, activate } }))
  const noop = () => {}
  return createRoot((dispose) => {
    const manager = new ExtensionActivationManager({
      hostOwner: getOwner()!,
      importModule,
      addStyle: async () => noop,
      registerViewer: () => noop,
      registerToolRenderer: () => noop,
      registerCommand: () => noop,
      registerCompletion: () => noop,
      registerPanel: (_manifest, panel, valid) => {
        panels.set(panel.id, valid)
        return () => {
          if (panels.get(panel.id) === valid) panels.delete(panel.id)
        }
      },
      registerAnswerAction: (item, action, valid) => answers.register(item.id, action, valid),
      onActivationFailed: answers.activationFailed,
      callRpc: async () => undefined,
      listenEvents: () => noop,
      readSetting: () => undefined,
      updateSettings: async () => {},
    })
    const define = () =>
      answers.define(manifest, {
        available: () => true,
        activate: () => manager.activate(manifest),
        panelRegistered: (id) => panels.get(id)?.() ?? false,
      })
    const unload = () => {
      answers.remove(extensionID)
      return manager.deactivate(extensionID)
    }
    define()
    const open = mock<Parameters<typeof answers.runAnswer>[0]["open"]>()
    const run = (input?: Partial<Parameters<typeof answers.runAnswer>[0]>) =>
      answers.runAnswer({
        scope,
        turnID,
        extensionID,
        id,
        sessionID: "session",
        directory: "/project",
        text: " first\n\nsecond ",
        valid: () => true,
        open,
        ...input,
      })
    const busy = () => answers.answerBusy(scope, turnID, extensionID, id)
    return { answers, importModule, run, busy, open, define, unload, dispose }
  })
}

test("listing is lazy; duplicate clicks are ignored and different turns share activation", async () => {
  const activation = Promise.withResolvers<void>()
  const run = mock(async (input: AnswerInvocation) => {
    const opened = input.panels.open("formulas", { key: input.turnID, state: { resultID: "r1" } })
    expect(host.open).toHaveBeenCalledWith("formulas", { key: input.turnID, state: { resultID: "r1" } })
    await opened
  })
  const host = fixture(async (ctx) => {
    await activation.promise
    ctx.panels.register({ id: "formulas", component: () => null })
    ctx.answerActions!.register({ id, run })
  })
  expect(host.answers.answerActions()).toEqual([{ extensionID, id, title: "Extract" }])
  expect(host.importModule).not.toHaveBeenCalled()
  const first = host.run()
  expect(host.busy()).toBe(true)
  const duplicate = host.run()
  const second = host.run({ turnID: "turn-2" })
  await duplicate
  expect(host.importModule).toHaveBeenCalledTimes(1)
  expect(run).not.toHaveBeenCalled()
  activation.resolve()
  await Promise.all([first, second])
  expect(run).toHaveBeenCalledTimes(2)
  expect(run.mock.calls[0][0]).toMatchObject({ directory: "/project", sessionID: "session", text: " first\n\nsecond " })
  expect(host.busy()).toBe(false)
  await host.run()
  expect(host.importModule).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenCalledTimes(3)
  await host.unload()
  host.dispose()
})

test("cancelling during activation only revokes calls in the selected scope and turn", async () => {
  const activation = Promise.withResolvers<void>()
  const run = mock((_: AnswerInvocation) => {})
  const host = fixture(async (ctx) => {
    await activation.promise
    ctx.answerActions!.register({ id, run })
  })
  const first = host.run()
  const second = host.run({ turnID: "turn-2" })
  const third = host.run({ scope: "other-server/project/session" })
  host.answers.cancelAnswers(scope, turnID)
  expect(host.busy()).toBe(false)
  await expect(first).rejects.toMatchObject({ name: "AbortError" })
  expect(host.answers.answerBusy(scope, "turn-2", extensionID, id)).toBe(true)
  host.answers.cancelAnswers(scope)
  await expect(second).rejects.toMatchObject({ name: "AbortError" })
  activation.resolve()
  await third
  expect(run).toHaveBeenCalledTimes(1)
  await host.unload()
  host.dispose()
})

test("unload revokes the old invocation before cleanup and a late result cannot touch a new run", async () => {
  const oldStarted = Promise.withResolvers<AnswerInvocation>()
  const newStarted = Promise.withResolvers<AnswerInvocation>()
  const oldResult = Promise.withResolvers<void>()
  const newResult = Promise.withResolvers<void>()
  const lateOpen = Promise.withResolvers<string>()
  const cleanup = Promise.withResolvers<void>()
  let context: WebExtensionContext | undefined
  const host = fixture((ctx) => {
    const first = !context
    context = ctx
    ctx.panels.register({ id: "formulas", component: () => null })
    ctx.answerActions!.register({
      id,
      async run(input) {
        if (!first) {
          newStarted.resolve(input)
          await newResult.promise
          await input.panels.open("formulas", { key: turnID, state: { resultID: "new" } })
          return
        }
        oldStarted.resolve(input)
        await oldResult.promise
        await input.panels.open("formulas", { key: turnID }).then(
          () => lateOpen.resolve("opened"),
          (error) => lateOpen.resolve(error.name),
        )
      },
    })
    return first ? () => cleanup.promise : undefined
  })
  const old = host.run()
  const previousInvocation = await oldStarted.promise
  const obsoleteContext = context!
  const unloading = host.unload()
  expect(previousInvocation.signal.aborted).toBe(true)
  expect(host.busy()).toBe(false)
  expect(host.answers.answerActions()).toEqual([])
  await expect(old).rejects.toMatchObject({ name: "AbortError" })
  expect(() => obsoleteContext.answerActions!.register({ id, run() {} })).toThrow("stale")

  host.define()
  const fresh = host.run()
  const newInvocation = await newStarted.promise
  cleanup.resolve()
  await unloading
  oldResult.resolve()
  expect(await lateOpen.promise).toBe("AbortError")
  expect(host.busy()).toBe(true)
  expect(newInvocation.signal.aborted).toBe(false)
  expect(host.open).not.toHaveBeenCalled()
  newResult.resolve()
  await fresh
  expect(host.open).toHaveBeenCalledWith("formulas", { key: turnID, state: { resultID: "new" } })
  expect(host.busy()).toBe(false)
  await host.unload()
  host.dispose()
})

test("explicit disposal hides an action, aborts its work, and permits re-registration", async () => {
  const started = Promise.withResolvers<AnswerInvocation>()
  const pending = Promise.withResolvers<void>()
  let disposeAction = () => {}
  let context!: WebExtensionContext
  const host = fixture((ctx) => {
    context = ctx
    const registration = ctx.answerActions!.register({
      id,
      run(input) {
        started.resolve(input)
        return pending.promise
      },
    })
    disposeAction = () => registration.dispose()
    expect(() => ctx.answerActions!.register({ id, run() {} })).toThrow("Duplicate answer action")
    expect(() => ctx.answerActions!.register({ id: "foreign", run() {} })).toThrow("undeclared answer action")
  })
  const seen: Array<[number, boolean]> = []
  const stop = createRoot((dispose) => {
    createComputed(() => seen.push([host.answers.answerActions().length, host.busy()]))
    return dispose
  })
  const invocation = host.run()
  const input = await started.promise
  disposeAction()
  expect(input.signal.aborted).toBe(true)
  await expect(invocation).rejects.toMatchObject({ name: "AbortError" })
  expect(host.answers.answerActions()).toEqual([])
  const run = mock(() => {})
  context.answerActions!.register({ id, run })
  pending.resolve()
  await host.run()
  expect(run).toHaveBeenCalledTimes(1)
  if (!isServer) {
    expect(seen).toContainEqual([1, true])
    expect(seen).toContainEqual([0, false])
    expect(seen.at(-1)).toEqual([1, false])
  }
  stop()
  await host.unload()
  host.dispose()
})

test("failed activation and missing handlers reject without leaving the action busy", async () => {
  const failure = new Error("activation failed")
  let attempt = 0
  const run = mock(() => {})
  const host = fixture((ctx) => {
    attempt++
    if (attempt === 2) return
    const disposable = ctx.answerActions!.register({ id, run })
    if (attempt === 1) {
      disposable.dispose()
      throw failure
    }
  })
  // Explicit disposal during activation cancels the waiting call, but rollback
  // restores declaration visibility for the next activation attempt.
  await expect(host.run()).rejects.toMatchObject({ name: "AbortError" })
  await Bun.sleep(0)
  expect(host.answers.answerActions()).toHaveLength(1)
  expect(host.busy()).toBe(false)
  await expect(host.run()).rejects.toThrow("Missing answer action handler")
  expect(host.busy()).toBe(false)
  await host.unload()
  host.define()
  await host.run()
  expect(run).toHaveBeenCalledTimes(1)
  await host.unload()
  host.dispose()
})

test("activation rollback forwards the original error; a later click can retry", async () => {
  const failure = new Error("activation failed")
  let fail = true
  const run = mock(() => {})
  const host = fixture((ctx) => {
    ctx.answerActions!.register({ id, run })
    if (fail) throw failure
  })
  await expect(host.run()).rejects.toBe(failure)
  expect(host.busy()).toBe(false)
  expect(host.answers.answerActions()).toHaveLength(1)
  fail = false
  await host.run()
  expect(run).toHaveBeenCalledTimes(1)
  await host.unload()
  host.dispose()
})

test("open requires a current handle, a declared and registered panel, and valid options", async () => {
  let saved!: AnswerInvocation["panels"]
  let valid = true
  const host = fixture((ctx) => {
    const panel = ctx.panels.register({ id: "formulas", component: () => null })
    ctx.answerActions!.register({
      id,
      async run({ panels }) {
        saved = panels
        await expect(panels.open("other/formulas", { key: turnID })).rejects.toMatchObject({
          name: "InvalidPanelError",
        })
        await expect(panels.open("formulas", { key: "" })).rejects.toMatchObject({ name: "InvalidPanelError" })
        // @ts-expect-error Untrusted runtime input can bypass the TypeScript type.
        await expect(panels.open("formulas", { key: turnID, state: { resultID: 7 } })).rejects.toMatchObject({
          name: "InvalidPanelError",
        })
        panel.dispose()
        await expect(panels.open("formulas", { key: turnID })).rejects.toMatchObject({ name: "InvalidPanelError" })
        valid = false
        await expect(panels.open("other/formulas", { key: "" })).rejects.toMatchObject({ name: "AbortError" })
      },
    })
  })
  await expect(host.run({ valid: () => valid })).rejects.toMatchObject({ name: "AbortError" })
  valid = true
  await expect(saved.open("formulas", { key: turnID })).rejects.toMatchObject({ name: "AbortError" })
  expect(host.open).not.toHaveBeenCalled()
  await host.unload()
  host.dispose()
})

test("an error from the synchronous panel opener propagates and clears busy for retry", async () => {
  const error = new Error("No sidebar in this layout")
  error.name = "PanelUnavailableError"
  const host = fixture((ctx) => {
    ctx.panels.register({ id: "formulas", component: () => null })
    ctx.answerActions!.register({
      id,
      run: ({ panels }) => panels.open("formulas", { key: turnID }),
    })
  })
  await expect(
    host.run({
      open() {
        throw error
      },
    }),
  ).rejects.toBe(error)
  expect(host.busy()).toBe(false)
  await host.run()
  expect(host.open).toHaveBeenCalledWith("formulas", { key: turnID })
  await host.unload()
  host.dispose()
})
