import { describe, expect, mock, spyOn, test } from "bun:test"
import { createRoot, getOwner } from "solid-js"
import { ExtensionActivationManager } from "./activation"
import { createExtensionCommandHandler, createExtensionCommandPlaceholder } from "./command"
import { createCommandContextRegistry } from "./command-context"
import type { CommandContext, ExtensionCommandSource, StatusItemHandle, WebExtensionContext } from "./context"
import {
  createStatusItemManager,
  invokeStatusItemCommand,
  STATUS_ITEM_MAX_VISIBLE,
  STATUS_ITEM_TEXT_MAX,
  STATUS_ITEM_TOOLTIP_MAX,
  statusItemToneDotClass,
} from "./status-items"
import type { ExtensionInfo } from "./types"

function makeManifest(overrides: Partial<ExtensionInfo> = {}): ExtensionInfo {
  return {
    id: "acme.status-demo",
    version: "1.0.0",
    displayName: "Status Demo",
    enabled: true,
    state: "ready",
    activation: [],
    contributes: {
      commands: [{ id: "inspect", title: "Inspect status" }],
      statusItems: [
        { id: "first", title: "First item", command: "inspect" },
        { id: "second", title: "Second item" },
      ],
    },
    web: { base: "http://localhost/assets/", entry: "index.js", styles: [], apiVersion: 1 },
    ...overrides,
  }
}

function activationFixture(
  activate: (ctx: WebExtensionContext) => unknown,
  manifestOverrides?: Partial<ExtensionInfo>,
) {
  const statusManager = createStatusItemManager()
  const manifest = makeManifest(manifestOverrides)
  const importModule = mock(async () => ({ default: { id: manifest.id, apiVersion: 1, activate } }))
  const noop = () => {}
  const missing: Array<{ kind: string; id: string }> = []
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
      registerStatusItem: (item, contribution, valid) => statusManager.register(item, contribution, valid),
      onActivationFailed: (id) => statusManager.activationFailed(id),
      onMissingContributions: (_manifest, items) => missing.push(...items),
      callRpc: async () => undefined,
      listenEvents: () => noop,
      readSetting: () => undefined,
      updateSettings: async () => {},
    })
    return {
      statusManager,
      manager,
      manifest,
      missing,
      dispose: async () => {
        await manager.disposeAll()
        statusManager.clearAll()
        dispose()
      },
    }
  })
}

describe("extension status items registry", () => {
  test("rejects undeclared and duplicate status item ids", () => {
    const manager = createStatusItemManager()
    const manifest = makeManifest()

    expect(() => manager.register(manifest, { id: "undeclared" }, () => true)).toThrow("undeclared status item")

    const handle = manager.register(manifest, { id: "first" }, () => true)
    expect(() => manager.register(manifest, { id: "first" }, () => true)).toThrow("Duplicate status item")

    // Re-registering after explicit disposal succeeds.
    handle.dispose()
    const next = manager.register(manifest, { id: "first" }, () => true)
    next.update({ text: "OK" })
    expect(manager.statusItems()).toHaveLength(1)
    next.dispose()
  })

  test("stays hidden before update, on empty or whitespace text, and when visible=false", () => {
    const manager = createStatusItemManager()
    const manifest = makeManifest()
    const handle = manager.register(manifest, { id: "second" }, () => true)

    expect(manager.statusItems()).toEqual([])

    handle.update({ text: "   \t\n  " })
    expect(manager.statusItems()).toEqual([])

    handle.update({ text: "WLS 1", visible: false })
    expect(manager.statusItems()).toEqual([])

    handle.update({ text: "  WLS 1  ", tooltip: "a.wls: Ready\nb.wls: Running", tone: "info" })
    expect(manager.statusItems()).toEqual([
      {
        key: "acme.status-demo/second",
        extensionID: "acme.status-demo",
        extensionName: "Status Demo",
        id: "second",
        title: "Second item",
        order: 1,
        text: "WLS 1",
        tooltip: "a.wls: Ready\nb.wls: Running",
        tone: "info",
      },
    ])

    handle.update({ text: "" })
    expect(manager.statusItems()).toEqual([])
  })

  test("truncates text to 24 chars, tooltip to 500 chars with newlines preserved, and validates tone", () => {
    const manager = createStatusItemManager()
    const manifest = makeManifest()
    const handle = manager.register(manifest, { id: "first" }, () => true)

    const longText = "一二三四五六七八九十1234567890ABCD超出部分"
    const longTooltip = `${"a".repeat(250)}\n${"b".repeat(300)}`

    handle.update({
      text: longText,
      tooltip: longTooltip,
      tone: "invalid-tone" as never,
    })

    const [entry] = manager.statusItems()
    expect(entry).toBeDefined()
    expect(Array.from(entry!.text)).toHaveLength(STATUS_ITEM_TEXT_MAX)
    expect(entry!.text).toBe("一二三四五六七八九十1234567890ABCD")
    expect(Array.from(entry!.tooltip!)).toHaveLength(STATUS_ITEM_TOOLTIP_MAX)
    expect(entry!.tooltip).toContain("\n")
    expect(entry!.tone).toBe("neutral")

    for (const tone of ["neutral", "info", "success", "warning", "error"] as const) {
      handle.update({ text: tone, tone })
      expect(manager.statusItems()[0]?.tone).toBe(tone)
    }

    expect(statusItemToneDotClass("neutral")).toBeUndefined()
    expect(statusItemToneDotClass("info")).toBe("bg-icon-info-base")
    expect(statusItemToneDotClass("success")).toBe("bg-icon-success-base")
    expect(statusItemToneDotClass("warning")).toBe("bg-icon-warning-base")
    expect(statusItemToneDotClass("error")).toBe("bg-icon-critical-base")
  })

  test("removes items on deactivate, uninstall, activation failure, safe mode, and connection switch; old handles silently no-op", async () => {
    let captured: StatusItemHandle | undefined
    const host = activationFixture((ctx) => {
      ctx.commands.register({ id: "inspect", run() {} })
      captured = ctx.statusItems!.register({ id: "first" })
      captured.update({ text: "Active", tone: "success" })
      ctx.statusItems!.register({ id: "second" })
    })

    try {
      await host.manager.activate(host.manifest)
      expect(host.missing).toEqual([])
      expect(host.statusManager.statusItems().map((item) => item.text)).toEqual(["Active"])

      // Deactivation removes status items and silences old handle updates.
      await host.manager.deactivate(host.manifest.id)
      expect(host.statusManager.statusItems()).toEqual([])
      expect(() => captured!.update({ text: "Zombie", tone: "error" })).not.toThrow()
      expect(host.statusManager.statusItems()).toEqual([])
    } finally {
      await host.dispose()
    }

    // Activation failure rolls back any already-registered status item and silences its handle.
    let failedHandle: StatusItemHandle | undefined
    const failing = activationFixture((ctx) => {
      failedHandle = ctx.statusItems!.register({ id: "first" })
      failedHandle.update({ text: "Partial", tone: "warning" })
      throw new Error("boom during activate")
    })
    try {
      await expect(failing.manager.activate(failing.manifest)).rejects.toThrow("boom during activate")
      expect(failing.statusManager.statusItems()).toEqual([])
      expect(() => failedHandle!.update({ text: "Late", tone: "error" })).not.toThrow()
      expect(failing.statusManager.statusItems()).toEqual([])
    } finally {
      await failing.dispose()
    }

    // remove() (uninstall/disable) and clearAll() (safe mode / connection switch) also dispose and silence handles.
    const manager = createStatusItemManager()
    const manifestA = makeManifest({ id: "ext.a", displayName: "A" })
    const manifestB = makeManifest({ id: "ext.b", displayName: "B" })
    const handleA = manager.register(manifestA, { id: "first" }, () => true)
    const handleB = manager.register(manifestB, { id: "first" }, () => true)
    handleA.update({ text: "A" })
    handleB.update({ text: "B" })
    expect(manager.statusItems().map((item) => item.text)).toEqual(["A", "B"])

    manager.remove("ext.a")
    expect(manager.statusItems().map((item) => item.text)).toEqual(["B"])
    handleA.update({ text: "A2" })
    expect(manager.statusItems().map((item) => item.text)).toEqual(["B"])

    manager.clearAll()
    expect(manager.statusItems()).toEqual([])
    handleB.update({ text: "B2" })
    expect(manager.statusItems()).toEqual([])
  })

  test("sorts by extension displayName then manifest order, caps at 6 globally, and logs overflow", () => {
    const manager = createStatusItemManager()
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const zeta = makeManifest({
        id: "ext.zeta",
        displayName: "Zeta",
        contributes: {
          statusItems: [
            { id: "z1", title: "Z1" },
            { id: "z2", title: "Z2" },
            { id: "z3", title: "Z3" },
          ],
        },
      })
      const alpha = makeManifest({
        id: "ext.alpha",
        displayName: "Alpha",
        contributes: {
          statusItems: [
            { id: "a1", title: "A1" },
            { id: "a2", title: "A2" },
            { id: "a3", title: "A3" },
          ],
        },
      })
      const mid = makeManifest({
        id: "ext.mid",
        displayName: "Mid",
        contributes: {
          statusItems: [
            { id: "m1", title: "M1" },
            { id: "m2", title: "M2" },
          ],
        },
      })

      // Register out of displayName and manifest order.
      manager.register(zeta, { id: "z3" }, () => true).update({ text: "Z3" })
      manager.register(zeta, { id: "z1" }, () => true).update({ text: "Z1" })
      manager.register(zeta, { id: "z2" }, () => true).update({ text: "Z2" })
      manager.register(alpha, { id: "a3" }, () => true).update({ text: "A3" })
      manager.register(alpha, { id: "a1" }, () => true).update({ text: "A1" })
      manager.register(alpha, { id: "a2" }, () => true).update({ text: "A2" })
      manager.register(mid, { id: "m2" }, () => true).update({ text: "M2" })
      manager.register(mid, { id: "m1" }, () => true).update({ text: "M1" })

      const items = manager.statusItems()
      expect(items).toHaveLength(STATUS_ITEM_MAX_VISIBLE)
      expect(items.map((item) => item.text)).toEqual(["A1", "A2", "A3", "M1", "M2", "Z1"])
      expect(warn).toHaveBeenCalledTimes(1)
      const [message] = warn.mock.calls[0]!
      expect(typeof message).toBe("string")
      expect(message).toContain("limit exceeded")
      expect(message).toContain("ext.zeta/z2")
      expect(message).toContain("ext.zeta/z3")
    } finally {
      warn.mockRestore()
    }
  })
})

describe("status item command invocation", () => {
  test("clicks execute the declared command with source='status' and a synchronously frozen context snapshot across lazy activation", async () => {
    const statusManager = createStatusItemManager()
    const contextRegistry = createCommandContextRegistry()
    const manifest = makeManifest()
    const handle = statusManager.register(manifest, { id: "first" }, () => true)
    handle.update({ text: "Inspect", tone: "info" })
    const second = statusManager.register(manifest, { id: "second" }, () => true)
    second.update({ text: "Read-only" })

    let active = true
    let currentContext: CommandContext = {
      directory: "/repo-a",
      sessionID: "ses-a",
      file: { directory: "/repo-a", path: "notes/calc.wls" },
    }
    const release = contextRegistry.register({
      active: () => active,
      read: () => currentContext,
    })

    const gate = Promise.withResolvers<void>()
    const received: Array<{ source: ExtensionCommandSource | undefined; context: CommandContext | undefined }> = []
    let liveRunner: ReturnType<typeof createExtensionCommandHandler> | undefined

    const placeholder = createExtensionCommandPlaceholder({
      id: "ext.acme.status-demo.inspect",
      snapshot: () => contextRegistry.snapshot(),
      activate: async () => {
        await gate.promise
        liveRunner = createExtensionCommandHandler({
          extensionID: manifest.id,
          commandID: "inspect",
          title: "Inspect status",
          run: (source, context) => {
            received.push({ source, context })
          },
          toast: () => {},
        })
      },
      resolve: () => liveRunner,
    })

    const [clickable, nonClickable] = statusManager.statusItems()
    expect(clickable?.commandID).toBe("ext.acme.status-demo.inspect")
    expect(nonClickable?.commandID).toBeUndefined()

    // Non-clickable item never invokes trigger.
    const triggered: Array<{ id: string; source: ExtensionCommandSource | undefined }> = []
    expect(
      invokeStatusItemCommand(nonClickable!, (id, source) => {
        triggered.push({ id, source })
      }),
    ).toBe(false)
    expect(triggered).toEqual([])

    // Clickable item invokes command path with source="status" and captures context synchronously.
    let pending: Promise<void> | undefined
    const fired = invokeStatusItemCommand(clickable!, (id, source) => {
      triggered.push({ id, source })
      expect(id).toBe("ext.acme.status-demo.inspect")
      pending = placeholder(source)
    })
    expect(fired).toBe(true)
    expect(triggered).toEqual([{ id: "ext.acme.status-demo.inspect", source: "status" }])

    // Navigate away while activation is still pending; frozen snapshot must not drift.
    currentContext = {
      directory: "/repo-b",
      sessionID: "ses-b",
      file: { directory: "/repo-b", path: "other.ts" },
    }
    active = false
    gate.resolve()
    await pending

    expect(received).toHaveLength(1)
    expect(received[0]!.source).toBe("status")
    expect(received[0]!.context).toEqual({
      directory: "/repo-a",
      sessionID: "ses-a",
      file: { directory: "/repo-a", path: "notes/calc.wls" },
    })
    expect(Object.isFrozen(received[0]!.context)).toBe(true)
    expect(Object.isFrozen(received[0]!.context?.file)).toBe(true)

    release()
    statusManager.clearAll()
  })
})
