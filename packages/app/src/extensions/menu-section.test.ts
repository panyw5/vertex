import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createMenuActionManager, type MenuActionItem } from "./menu-actions"
import {
  buildExtensionMenuNodes,
  groupExtensionMenuItems,
  invokeExtensionMenuItem,
} from "./menu-section-model"
import type { ExtensionInfo } from "./types"

function sampleManifest(id: string, displayName: string, menus: ExtensionInfo["contributes"]["menus"]): ExtensionInfo {
  return {
    id,
    version: "1.0.0",
    displayName,
    enabled: true,
    state: "ready",
    activation: [],
    contributes: { menus },
    web: { base: "http://localhost/assets/", entry: "index.js", styles: [], apiVersion: 1 },
  }
}

describe("menu-section grouping, collapsing, and invocation lifecycle", () => {
  test("groups items by extension, sorts extensions by name, and preserves manifest order within each extension", () => {
    const items: MenuActionItem[] = [
      { extensionID: "ext.z", extensionName: "Zebra", id: "second", title: "Second" },
      { extensionID: "ext.a", extensionName: "Alpha", id: "only", title: "Only" },
      { extensionID: "ext.z", extensionName: "Zebra", id: "first", title: "First" },
      { extensionID: "ext.b2", extensionName: "Beta", id: "b2", title: "B2" },
      { extensionID: "ext.b1", extensionName: "Beta", id: "b1", title: "B1" },
    ]
    expect(groupExtensionMenuItems(items)).toEqual([
      {
        extensionID: "ext.a",
        extensionName: "Alpha",
        items: [{ extensionID: "ext.a", extensionName: "Alpha", id: "only", title: "Only" }],
      },
      {
        extensionID: "ext.b1",
        extensionName: "Beta",
        items: [{ extensionID: "ext.b1", extensionName: "Beta", id: "b1", title: "B1" }],
      },
      {
        extensionID: "ext.b2",
        extensionName: "Beta",
        items: [{ extensionID: "ext.b2", extensionName: "Beta", id: "b2", title: "B2" }],
      },
      {
        extensionID: "ext.z",
        extensionName: "Zebra",
        items: [
          { extensionID: "ext.z", extensionName: "Zebra", id: "second", title: "Second" },
          { extensionID: "ext.z", extensionName: "Zebra", id: "first", title: "First" },
        ],
      },
    ])
  })

  test("collapses >=2 items per extension into a named submenu, keeps 1-item extensions flat, and returns empty when no items or no snapshot", () => {
    const items: MenuActionItem[] = [
      { extensionID: "ext.zeta", extensionName: "Zeta", id: "z2", title: "Zeta Two" },
      { extensionID: "ext.alpha", extensionName: "Alpha", id: "a1", title: "Alpha One" },
      { extensionID: "ext.zeta", extensionName: "Zeta", id: "z1", title: "Zeta One" },
    ]

    // Empty list or missing snapshot (e.g. file link outside directory) -> nothing rendered.
    expect(buildExtensionMenuNodes([], true)).toEqual([])
    expect(buildExtensionMenuNodes(items, false)).toEqual([])

    // Alpha is flat, Zeta is collapsed into a submenu preserving manifest order [z2, z1].
    expect(buildExtensionMenuNodes(items, true)).toEqual([
      {
        kind: "item",
        item: { extensionID: "ext.alpha", extensionName: "Alpha", id: "a1", title: "Alpha One" },
      },
      {
        kind: "submenu",
        extensionID: "ext.zeta",
        extensionName: "Zeta",
        items: [
          { extensionID: "ext.zeta", extensionName: "Zeta", id: "z2", title: "Zeta Two" },
          { extensionID: "ext.zeta", extensionName: "Zeta", id: "z1", title: "Zeta One" },
        ],
      },
    ])
  })

  test("disposing the menu owner immediately after select (Kobalte menu close) does not abort async activation or execution", async () => {
    const manager = createMenuActionManager()
    const activationGate = Promise.withResolvers<void>()
    const executed = Promise.withResolvers<string>()
    const manifest = sampleManifest("acme.async", "Async Ext", [{ id: "run", title: "Run Async", targets: ["file"] }])
    let activated = false
    manager.define(manifest, {
      available: () => true,
      activate: async () => {
        if (activated) return
        await activationGate.promise
        activated = true
        manager.register(
          manifest.id,
          {
            id: "run",
            async run({ target, signal }) {
              expect(signal.aborted).toBe(false)
              executed.resolve(target.kind === "file" ? target.path : target.sessionID)
            },
          },
          () => true,
        )
      },
    })

    const item = manager.menuActions("file")[0]!
    let pending!: Promise<void>
    // Simulate Kobalte ContextMenu.Content owning the item render and disposing
    // immediately as the menu closes upon selection.
    const disposeMenuContent = createRoot((dispose) => {
      pending = invokeExtensionMenuItem(
        item,
        {
          scope: "file-tab:s1",
          target: { kind: "file", directory: "/workspace", path: "src/index.ts" },
          valid: () => true,
        },
        {
          run: manager.runMenu,
          cancel: manager.cancelMenus,
          toast: () => {},
          failedMessage: () => "Menu action failed.",
        },
      )
      return dispose
    })

    // Close & unmount menu content while activation is still awaiting.
    disposeMenuContent()

    activationGate.resolve()
    expect(await executed.promise).toBe("src/index.ts")
    await pending
  })

  test("stale target skips invocation, mid-flight invalidation aborts signal, createValid works, and real errors trigger toast", async () => {
    const manager = createMenuActionManager()
    const manifest = sampleManifest("acme.stale", "Stale Ext", [
      { id: "slow", title: "Slow Action", targets: ["session"] },
      { id: "boom", title: "Broken Action", targets: ["session"] },
    ])
    const slowStarted = Promise.withResolvers<AbortSignal>()
    const slowHold = Promise.withResolvers<void>()
    let activateCalls = 0
    let registered = false
    manager.define(manifest, {
      available: () => true,
      activate: async () => {
        activateCalls++
        if (registered) return
        registered = true
        manager.register(
          manifest.id,
          {
            id: "slow",
            run({ signal }) {
              slowStarted.resolve(signal)
              return slowHold.promise
            },
          },
          () => true,
        )
        manager.register(
          manifest.id,
          {
            id: "boom",
            run() {
              throw new Error("boom")
            },
          },
          () => true,
        )
      },
    })

    const toasts: Array<{ variant: "error"; title: string; description: string }> = []
    const deps = {
      run: manager.runMenu,
      cancel: manager.cancelMenus,
      toast: (input: { variant: "error"; title: string; description: string }) => toasts.push(input),
      failedMessage: () => "Menu action failed.",
    }
    const items = manager.menuActions("session")
    const slowItem = items.find((item) => item.id === "slow")!
    const boomItem = items.find((item) => item.id === "boom")!

    // 1. Stale at select time -> never activates, no toast.
    await invokeExtensionMenuItem(
      slowItem,
      {
        scope: "sidebar:1",
        target: { kind: "session", directory: "/workspace", sessionID: "s1" },
        valid: () => false,
      },
      deps,
    )
    expect(activateCalls).toBe(0)
    expect(toasts).toEqual([])

    // 2. Target disappears mid-flight via createValid -> reactive watcher aborts signal and suppresses toast.
    const [exists, setExists] = createRoot(() => createSignal(true))
    const running = invokeExtensionMenuItem(
      slowItem,
      {
        scope: "sidebar:1",
        target: { kind: "session", directory: "/workspace", sessionID: "s1" },
        createValid: () => exists,
      },
      deps,
    )
    const signal = await slowStarted.promise
    expect(signal.aborted).toBe(false)
    setExists(false)
    await running
    expect(signal.aborted).toBe(true)
    expect(toasts).toEqual([])
    slowHold.resolve()

    // 3. Non-abort failure while target still exists -> shows error toast.
    await invokeExtensionMenuItem(
      boomItem,
      {
        scope: "sidebar:1",
        target: { kind: "session", directory: "/workspace", sessionID: "s1" },
        valid: () => true,
      },
      deps,
    )
    expect(toasts).toEqual([{ variant: "error", title: "Broken Action", description: "Menu action failed." }])
  })
})
