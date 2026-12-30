import { describe, expect, test } from "bun:test"
import type { ExtensionContext, StatusItemState } from "@opencode-ai/extension-kit/web"
import wlsExtension, {
  applyWlsKernelStatus,
  prettyDefinition,
  stripNamePrefix,
  summarizeWlsKernels,
  wlsKernelEventStatus,
  type KernelStatus,
} from "../src/web"

describe("prettyDefinition", () => {
  test("renders own values with =", () => {
    expect(prettyDefinition("HoldPattern[a] :> 1")).toBe("a = 1")
    expect(prettyDefinition("HoldPattern[t] :> {1, 4, 9}")).toBe("t = {1, 4, 9}")
  })

  test("renders function definitions with :=", () => {
    expect(prettyDefinition("HoldPattern[ff[x_]] :> x + 1")).toBe("ff[x_] := x + 1")
    expect(prettyDefinition("HoldPattern[gg[y_][z_]] :> y*z")).toBe("gg[y_][z_] := y*z")
  })

  test("joins multiple parts and leaves empties out", () => {
    expect(prettyDefinition("HoldPattern[a] :> 1; HoldPattern[f[x_]] :> x")).toBe("a = 1; f[x_] := x")
    expect(prettyDefinition("")).toBe("")
  })
})

describe("stripNamePrefix", () => {
  test("drops a redundant leading name assignment", () => {
    expect(stripNamePrefix("label", 'label = "mean is 11"')).toBe('"mean is 11"')
    expect(stripNamePrefix("f", "f[x_] := x + 1")).toBe("f[x_] := x + 1")
    expect(stripNamePrefix("a", "a = 1")).toBe("1")
  })

  test("keeps text that does not start with the name", () => {
    expect(stripNamePrefix("a", "b = 1")).toBe("b = 1")
    expect(stripNamePrefix("a", "a2 = 1")).toBe("a2 = 1")
  })
})

describe("summarizeWlsKernels", () => {
  test("hides when there are no active kernels or only stopped kernels", () => {
    expect(summarizeWlsKernels([])).toEqual({ text: "", visible: false, tone: "neutral" })
    expect(summarizeWlsKernels([{ path: "/ws/a.wls", status: "stopped" }])).toEqual({
      text: "",
      visible: false,
      tone: "neutral",
    })
  })

  test("picks the most severe tone: error > running/paused > starting > ready/idle", () => {
    expect(
      summarizeWlsKernels([
        { path: "/ws/a.wls", status: "ready" },
        { path: "/ws/b.wls", status: "unknown" },
      ]),
    ).toEqual({
      text: "WLS 2",
      tooltip: "a.wls: Ready\nb.wls: Idle",
      tone: "success",
      visible: true,
    })

    expect(
      summarizeWlsKernels([
        { path: "/ws/a.wls", status: "ready" },
        { path: "/ws/b.wls", status: "starting" },
      ]),
    ).toMatchObject({ text: "WLS 2", tone: "info", visible: true })

    expect(
      summarizeWlsKernels([
        { path: "/ws/a.wls", status: "starting" },
        { path: "/ws/b.wls", status: "running" },
      ]),
    ).toMatchObject({ text: "WLS 2", tone: "warning", visible: true })

    expect(
      summarizeWlsKernels([
        { path: "/ws/a.wls", status: "ready" },
        { path: "/ws/b.wls", status: "paused" },
      ]),
    ).toMatchObject({ text: "WLS 2", tone: "warning", visible: true })

    expect(
      summarizeWlsKernels([
        { path: "/ws/a.wls", status: "running" },
        { path: "/ws/b.wls", status: "error" },
      ]),
    ).toMatchObject({ text: "WLS 2", tone: "error", visible: true })
  })

  test("formats multi-line tooltip with basenames for POSIX and Windows paths and respects locale", () => {
    const result = summarizeWlsKernels(
      [
        { path: "C:\\work\\zeta.wls", status: "running" },
        { path: "/Users/dev/alpha.wls", status: "ready" },
        { path: "/Users/dev/stopped.wls", status: "stopped" },
      ],
      "zh",
    )
    expect(result).toEqual({
      text: "WLS 2",
      tooltip: "alpha.wls: 就绪\nzeta.wls: 运行中…",
      tone: "warning",
      visible: true,
    })
  })
})

describe("wlsKernelEventStatus and applyWlsKernelStatus", () => {
  test("maps protocol events identically to the viewer and ignores non-protocol events", () => {
    expect(wlsKernelEventStatus({ path: "/a.wls", kind: "protocol", type: "ready" })).toEqual({
      path: "/a.wls",
      status: "ready",
    })
    expect(wlsKernelEventStatus({ path: "/a.wls", kind: "protocol", type: "paused" })).toEqual({
      path: "/a.wls",
      status: "paused",
    })
    expect(wlsKernelEventStatus({ path: "/a.wls", kind: "protocol", type: "done" })).toEqual({
      path: "/a.wls",
      status: "ready",
    })
    expect(wlsKernelEventStatus({ path: "/a.wls", kind: "protocol", type: "kernel-exit" })).toEqual({
      path: "/a.wls",
      status: "stopped",
    })
    expect(wlsKernelEventStatus({ path: "/a.wls", kind: "protocol", type: "kernel-error" })).toEqual({
      path: "/a.wls",
      status: "error",
    })
    expect(wlsKernelEventStatus({ path: "/a.wls", kind: "protocol", type: "bridge-error" })).toEqual({
      path: "/a.wls",
      status: "error",
    })
    expect(wlsKernelEventStatus({ path: "/a.wls", kind: "output", text: "hi" })).toBeUndefined()
    expect(wlsKernelEventStatus({ path: "/a.wls", kind: "protocol", type: "result" })).toBeUndefined()
  })

  test("removes kernel entry on stopped status", () => {
    let map = new Map<string, KernelStatus>()
    map = applyWlsKernelStatus(map, { path: "/a.wls", status: "ready" })
    map = applyWlsKernelStatus(map, { path: "/b.wls", status: "paused" })
    expect(map.size).toBe(2)
    map = applyWlsKernelStatus(map, { path: "/a.wls", status: "stopped" })
    expect([...map.entries()]).toEqual([["/b.wls", "paused"]])
  })
})

describe("wls-repl activate status item wiring", () => {
  function mockContext(options: {
    withStatusItems?: boolean
    initialList?: Promise<Array<{ path: string; status: KernelStatus }>>
  }) {
    const controller = new AbortController()
    const updates: StatusItemState[] = []
    let statusDisposed = false
    let eventDisposed = false
    let eventListener: ((data: unknown, meta: { directory?: string }) => void) | undefined
    const rpcCalls: string[] = []

    const ctx = {
      id: "local.wls-repl",
      version: "1.0.0",
      signal: controller.signal,
      fileViewers: {
        register: () => ({ dispose() {} }),
      },
      toolRenderers: { register: () => ({ dispose() {} }) },
      panels: { register: () => ({ dispose() {} }) },
      commands: { register: () => ({ dispose() {} }) },
      completions: { register: () => ({ dispose() {} }) },
      assets: { url: (p: string) => p },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      rpc: {
        call: async <T,>(method: string): Promise<T> => {
          rpcCalls.push(method)
          return (await (options.initialList ?? Promise.resolve([]))) as T
        },
      },
      events: {
        on: (_name: string, listener: (data: unknown, meta: { directory?: string }) => void) => {
          eventListener = listener
          return {
            dispose() {
              eventDisposed = true
              eventListener = undefined
            },
          }
        },
      },
      settings: {
        get: () => () => undefined,
        update: async () => {},
      },
      ...(options.withStatusItems
        ? {
            statusItems: {
              register: (contribution: { id: string }) => {
                expect(contribution.id).toBe("kernels")
                return {
                  update(state: StatusItemState) {
                    updates.push(state)
                  },
                  dispose() {
                    statusDisposed = true
                  },
                }
              },
            },
          }
        : {}),
    } as unknown as ExtensionContext

    return {
      ctx,
      controller,
      updates,
      rpcCalls,
      emit: (data: unknown) => eventListener?.(data, {}),
      isStatusDisposed: () => statusDisposed,
      isEventDisposed: () => eventDisposed,
    }
  }

  test("skips cleanly on old hosts without ctx.statusItems", async () => {
    const mock = mockContext({ withStatusItems: false })
    const cleanup = await wlsExtension.activate(mock.ctx)
    expect(mock.rpcCalls).toEqual([])
    if (typeof cleanup === "function") cleanup()
  })

  test("loads initial kernel.list, applies MESSAGE_EVENT updates, and cleans up on signal abort", async () => {
    const initial = Promise.withResolvers<Array<{ path: string; status: KernelStatus }>>()
    const mock = mockContext({ withStatusItems: true, initialList: initial.promise })
    const cleanup = await wlsExtension.activate(mock.ctx)

    expect(mock.rpcCalls).toEqual(["kernel.list"])

    initial.resolve([
      { path: "/ws/a.wls", status: "ready" },
      { path: "/ws/b.wls", status: "starting" },
    ])
    await Promise.resolve()
    await Promise.resolve()

    expect(mock.updates.at(-1)).toEqual({
      text: "WLS 2",
      tooltip: "a.wls: Ready\nb.wls: Starting kernel…",
      tone: "info",
      visible: true,
    })

    // Incremental events update tone and hide once all kernels exit.
    mock.emit({ path: "/ws/b.wls", kind: "protocol", type: "paused" })
    expect(mock.updates.at(-1)).toMatchObject({ text: "WLS 2", tone: "warning", visible: true })

    mock.emit({ path: "/ws/b.wls", kind: "protocol", type: "bridge-error" })
    expect(mock.updates.at(-1)).toMatchObject({ text: "WLS 2", tone: "error", visible: true })

    mock.emit({ path: "/ws/b.wls", kind: "protocol", type: "kernel-exit" })
    expect(mock.updates.at(-1)).toEqual({
      text: "WLS 1",
      tooltip: "a.wls: Ready",
      tone: "success",
      visible: true,
    })

    mock.emit({ path: "/ws/a.wls", kind: "protocol", type: "kernel-exit" })
    expect(mock.updates.at(-1)).toEqual({ text: "", visible: false, tone: "neutral" })

    // Aborting context.signal disposes subscriptions and handle.
    mock.controller.abort()
    expect(mock.isEventDisposed()).toBe(true)
    expect(mock.isStatusDisposed()).toBe(true)

    const countAfterAbort = mock.updates.length
    mock.emit({ path: "/ws/c.wls", kind: "protocol", type: "ready" })
    expect(mock.updates).toHaveLength(countAfterAbort)

    if (typeof cleanup === "function") cleanup()
  })
})
