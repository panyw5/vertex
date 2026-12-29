import { expect, spyOn, test } from "bun:test"
import { catchError, createRoot, getOwner } from "solid-js"
import { addExtensionStyle, ExtensionActivationManager, type ActivationDeps } from "./activation"
import type { WebExtensionContext } from "./context"
import type { ExtensionInfo } from "./types"

function manifest(id = "test.lifecycle"): ExtensionInfo {
  return {
    id,
    version: "1.0.0",
    displayName: "Lifecycle",
    enabled: true,
    state: "ready",
    activation: [],
    contributes: { commands: [{ id: "run", title: "Run" }] },
    web: { base: "http://localhost/assets/", entry: "index.js", styles: ["index.css"], apiVersion: 1 },
  }
}

function fixture(activate: (context: WebExtensionContext) => unknown, overrides: Partial<ActivationDeps> = {}) {
  return createRoot((dispose) => {
    const hostOwner = getOwner()!
    const contexts: WebExtensionContext[] = []
    const events: string[] = []
    const manager = new ExtensionActivationManager({
      hostOwner,
      importModule: async () => ({
        default: {
          id: manifest().id,
          apiVersion: 1,
          activate(context: WebExtensionContext) {
            contexts.push(context)
            context.commands.register({ id: "run", run: () => {} })
            return activate(context)
          },
        },
      }),
      addStyle: async () => () => events.push("style removed"),
      registerViewer: () => () => {},
      registerToolRenderer: () => () => {},
      registerPanel: () => () => {},
      registerCompletion: () => () => {},
      registerCommand: () => () => events.push("command removed"),
      callRpc: async () => undefined,
      listenEvents: () => () => {},
      readSetting: () => "dark",
      updateSettings: async () => {},
      ...overrides,
    })
    return { manager, events, contexts, dispose }
  })
}

test("invalidates context handles before abort listeners run and drops late bridge results", async () => {
  const rpc = Promise.withResolvers<unknown>()
  const settings = Promise.withResolvers<void>()
  const cleanup = Promise.withResolvers<void>()
  const delivered: unknown[] = []
  const requests: AbortSignal[] = []
  let dispatch: Parameters<ActivationDeps["listenEvents"]>[2] = () => {}
  let writeSignal: AbortSignal | undefined
  const { manager, contexts, events, dispose } = fixture(
    (ctx) => {
      ctx.events.on("tick", (data) => delivered.push(data))
      return () => cleanup.promise
    },
    {
      callRpc: (_, { signal }) => {
        requests.push(signal!)
        return rpc.promise
      },
      updateSettings: (_, _patch, signal) => {
        writeSignal = signal
        return settings.promise
      },
      listenEvents: (_, _name, listener) => {
        dispatch = listener
        return () => events.push("event removed")
      },
    },
  )
  await manager.activate(manifest())
  const [ctx] = contexts
  const theme = ctx.settings.get("theme")
  expect(theme()).toBe("dark")
  dispatch(1, {})
  const caller = new AbortController()
  const cancelled = ctx.rpc.call("read", undefined, { signal: caller.signal })
  caller.abort(new Error("caller cancelled"))
  await expect(cancelled).rejects.toThrow("caller cancelled")
  expect(ctx.signal.aborted).toBe(false)
  const lateRpc = ctx.rpc.call("read", undefined, { signal: new AbortController().signal })
  const lateWrite = ctx.settings.update({ theme: "light" })
  const outcomes = Promise.all([lateRpc.catch((error) => error), lateWrite.catch((error) => error)])
  expect(writeSignal).toBe(ctx.signal)
  ctx.signal.addEventListener("abort", () => dispatch(2, {}))
  const stop = manager.deactivate(ctx.id)
  expect(manager.active(ctx.id)).toBe(false)
  expect(ctx.signal.aborted).toBe(true)
  expect(requests.every((signal) => signal.aborted)).toBe(true)
  expect(theme()).toBeUndefined()
  dispatch(3, {})
  expect(delivered).toEqual([1])
  expect(() => ctx.events.on("tick", () => {})).toThrow("activation is stale")
  expect(() => ctx.commands.register({ id: "run", run: () => {} })).toThrow("activation is stale")
  for (const outcome of await outcomes) {
    expect(outcome).toMatchObject({ name: "AbortError", message: `Extension activation is stale: ${ctx.id}` })
  }
  await expect(ctx.rpc.call("read")).rejects.toThrow("activation is stale")
  await expect(ctx.settings.update({})).rejects.toThrow("activation is stale")
  expect(requests).toHaveLength(2)
  rpc.resolve("late")
  settings.reject(new Error("late settings rejection"))
  cleanup.resolve()
  await stop
  expect(events).toEqual(["event removed", "command removed", "style removed"])
  dispose()
})

test("bounds cleanup by id, releases resources once, and starts the next generation afterward", async () => {
  const cleanup = Promise.withResolvers<void>()
  const { manager, contexts, events, dispose } = fixture(
    () =>
      contexts.length === 1
        ? () => {
            events.push("cleanup")
            return cleanup.promise
          }
        : undefined,
    { cleanupTimeoutMs: 20 },
  )
  const item = manifest()
  await manager.activate(item)
  const first = manager.deactivate(item.id)
  const second = manager.deactivate(item.id)
  const restart = manager.activate(item)
  const duplicate = manager.activate(item)
  await Promise.resolve()
  expect(contexts).toHaveLength(1)
  expect(events).toEqual(["cleanup"])
  await Promise.all([first, second, restart, duplicate])
  expect(events).toEqual(["cleanup", "command removed", "style removed"])
  expect(contexts).toHaveLength(2)
  expect(contexts[1].signal).not.toBe(contexts[0].signal)
  expect(contexts[1].signal.aborted).toBe(false)
  cleanup.reject(new Error("after deadline"))
  await manager.disposeAll()
  expect(events).toEqual(["cleanup", "command removed", "style removed", "command removed", "style removed"])
  dispose()
})

test("a second stop cancels activation queued during cleanup", async () => {
  const cleanup = Promise.withResolvers<void>()
  const { manager, contexts, dispose } = fixture(() => () => cleanup.promise)
  const item = manifest()
  await manager.activate(item)
  const stop = manager.deactivate(item.id)
  const restart = manager.activate(item)
  const stopAll = manager.disposeAll()
  cleanup.resolve()
  await Promise.all([stop, restart, stopAll])
  expect(manager.get(item.id)).toBeUndefined()
  expect(contexts).toHaveLength(1)
  dispose()
})

test("a timed-out activation's late cleanup cannot act through stale handles or touch the new generation", async () => {
  const delayed = Promise.withResolvers<() => void>()
  const ranCleanup = Promise.withResolvers<void>()
  const { manager, contexts, events, dispose } = fixture(() => (contexts.length === 1 ? delayed.promise : undefined), {
    timeoutMs: 20,
  })
  const item = manifest()
  await expect(manager.activate(item)).rejects.toThrow("activation timed out")
  await manager.activate(item)
  delayed.resolve(() => {
    events.push("late cleanup")
    expect(() => contexts[0].commands.register({ id: "run", run: () => {} })).toThrow("activation is stale")
    ranCleanup.resolve()
    throw new Error("late cleanup failure")
  })
  await ranCleanup.promise
  expect(contexts[0].signal.aborted).toBe(true)
  expect(contexts[1].signal.aborted).toBe(false)
  expect(manager.active(item.id)).toBe(true)
  expect(events).toEqual(["command removed", "style removed", "late cleanup"])
  await manager.disposeAll()
  dispose()
})

test("aborting a pending stylesheet removes its link without waiting for a load event", async () => {
  const controller = new AbortController()
  const id = "test.lifecycle.pending-style"
  const container = document.createElement("div")
  const append = spyOn(document.head, "append").mockImplementation((...nodes) => container.append(...nodes))
  try {
    const pending = addExtensionStyle("http://localhost/slow.css", id, { signal: controller.signal })
    const find = () => container.querySelector(`link[data-extension="${id}"]`)
    expect(find()).not.toBeNull()
    controller.abort()
    expect(find()).toBeNull()
    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  } finally {
    append.mockRestore()
  }
})

test("a host registry rejection fails only this activation, never the owner's error boundary", async () => {
  const boundary: unknown[] = []
  const { manager, events, dispose } = createRoot((disposeRoot) => {
    // catchError stands in for the app-level ErrorBoundary that owns the host.
    let result!: ReturnType<typeof fixture>
    catchError(
      () => {
        result = fixture(() => {}, {
          registerCommand: () => {
            throw new Error("Extension registered undeclared command: run")
          },
        })
      },
      (error) => boundary.push(error),
    )
    return { ...result, dispose: () => (result.dispose(), disposeRoot()) }
  })
  await expect(manager.activate(manifest())).rejects.toThrow("undeclared command: run")
  expect(boundary).toEqual([])
  expect(events).toContain("style removed")
  dispose()
})
