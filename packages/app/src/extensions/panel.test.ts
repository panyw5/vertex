import { describe, expect, test } from "bun:test"
import { createMemo, createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { createSessionTabs } from "@/pages/session/helpers"
import { openSessionExtensionPanel } from "./panel-open-request"
import { extensionPanelTab, isExtensionPanelTab, parseExtensionPanelTab } from "./panel-tab"
import {
  evictExtensionPanelState,
  evictExtensionPanelTab,
  extensionPanelScope,
  extensionPanelTitle,
  getExtensionPanel,
  getExtensionPanelState,
  bindPanelInstance,
  registerExtensionPanel,
  patchExtensionPanelState,
} from "./panel-registry"

const scope = extensionPanelScope("server-1", "workspace/session-1")

describe("extension panel tabs", () => {
  test("parses extension, panel, key and state", () => {
    expect(parseExtensionPanelTab("ext://acme.wolfram-notebook/kernels?key=a&view=list")).toEqual({
      extensionID: "acme.wolfram-notebook",
      panelID: "kernels",
      key: "a",
      state: { view: "list" },
    })
    expect(parseExtensionPanelTab("ext://acme.demo/main")).toEqual({
      extensionID: "acme.demo",
      panelID: "main",
      state: {},
    })
  })

  test("rejects malformed tab values", () => {
    expect(parseExtensionPanelTab("file://src/a.ts")).toBeUndefined()
    expect(parseExtensionPanelTab("ext://nodot/main")).toBeUndefined()
    expect(parseExtensionPanelTab("ext://Acme.demo/main")).toBeUndefined()
    expect(parseExtensionPanelTab("ext://acme.demo/")).toBeUndefined()
    expect(parseExtensionPanelTab("ext://acme.demo/Main")).toBeUndefined()
    expect(parseExtensionPanelTab("ext://acme.demo/a/b")).toBeUndefined()
    expect(parseExtensionPanelTab(`ext://${"a".repeat(60)}.demo/main`)).toBeUndefined()
  })

  test("formats tab values that round-trip", () => {
    const tab = extensionPanelTab({
      extensionID: "acme.demo",
      panelID: "main",
      key: "k 1",
      state: { z: "2", a: "x&y" },
    })
    expect(tab).toBe("ext://acme.demo/main?key=k+1&a=x%26y&z=2")
    expect(isExtensionPanelTab(tab)).toBe(true)
    expect(parseExtensionPanelTab(tab)).toEqual({
      extensionID: "acme.demo",
      panelID: "main",
      key: "k 1",
      state: { a: "x&y", z: "2" },
    })
    expect(extensionPanelTab({ extensionID: "acme.demo", panelID: "main" })).toBe("ext://acme.demo/main")
    expect(() => extensionPanelTab({ extensionID: "bad", panelID: "main" })).toThrow()
  })
})

describe("extension panel registry", () => {
  test("disposing the real component revokes writes even with its placeholder mounted", async () => {
    let live = true
    const writes: string[] = []
    const props = bindPanelInstance(
      {
        composer: {
          async insertText(text) {
            writes.push(text)
          },
        },
        directory: () => "dir",
        sessionID: () => "session",
        state: () => ({}),
        close: () => writes.push("close"),
        setState: () => writes.push("state"),
      },
      () => live,
    )
    await props.composer!.insertText("first")
    live = false
    await expect(props.composer!.insertText("late")).rejects.toMatchObject({ name: "AbortError" })
    props.setState({})
    props.close()
    expect(writes).toEqual(["first"])
  })
  test("registers and disposes panels", () => {
    const component = () => null
    const dispose = registerExtensionPanel({ extensionID: "acme.demo", id: "main", title: "Demo", component })
    expect(getExtensionPanel("acme.demo", "main")?.component).toBe(component)
    expect(extensionPanelTitle(getExtensionPanel("acme.demo", "main")!)).toBe("Demo")
    dispose()
    expect(getExtensionPanel("acme.demo", "main")).toBeUndefined()
  })

  test("a stale disposer does not remove a newer registration", () => {
    const first = registerExtensionPanel({ extensionID: "acme.demo", id: "main", title: "A", component: () => null })
    const second = registerExtensionPanel({
      extensionID: "acme.demo",
      id: "main",
      title: () => "B",
      component: () => null,
    })
    first()
    expect(extensionPanelTitle(getExtensionPanel("acme.demo", "main")!)).toBe("B")
    second()
    expect(getExtensionPanel("acme.demo", "main")).toBeUndefined()
  })
})

describe("extension panel state", () => {
  test("clears stored state when the extension is torn down", () => {
    const dispose = registerExtensionPanel({
      extensionID: "acme.demo",
      id: "main",
      title: "Demo",
      component: () => null,
    })
    const tab = extensionPanelTab({ extensionID: "acme.demo", panelID: "main" })
    const keyed = extensionPanelTab({ extensionID: "acme.demo", panelID: "main", key: "a" })
    const foreign = extensionPanelTab({ extensionID: "acme.other", panelID: "main" })

    const anotherServer = extensionPanelScope("server-2", "workspace/session-1")
    patchExtensionPanelState(scope, tab, { view: "list" })
    patchExtensionPanelState(anotherServer, keyed, { view: "grid" })
    patchExtensionPanelState(scope, foreign, { view: "rows" })
    expect(getExtensionPanelState(scope, tab)).toEqual({ view: "list" })

    // Uninstall/disable funnels through the host's clearPlaceholders, which
    // evicts every tab state the extension owns — keyed instances included.
    expect(evictExtensionPanelState("acme.demo")).toBe(2)
    expect(getExtensionPanelState(scope, tab)).toBeUndefined()
    expect(getExtensionPanelState(anotherServer, keyed)).toBeUndefined()
    expect(getExtensionPanelState(scope, foreign)).toEqual({ view: "rows" })

    dispose()
    evictExtensionPanelState("acme.other")
  })

  test("closing a tab preserves other keys, sessions, workspaces and servers", () => {
    const first = extensionPanelTab({ extensionID: "acme.demo", panelID: "main", key: "turn-1" })
    const second = extensionPanelTab({ extensionID: "acme.demo", panelID: "main", key: "turn-2" })
    const others = [
      extensionPanelScope("server-1", "workspace/session-2"),
      extensionPanelScope("server-1", "other-workspace/session-1"),
      extensionPanelScope("server-2", "workspace/session-1"),
    ]
    patchExtensionPanelState(scope, first, { n: "1" })
    patchExtensionPanelState(scope, second, { n: "2" })
    for (const other of others) patchExtensionPanelState(other, first, { n: other })

    expect(evictExtensionPanelTab(scope, first)).toBe(1)
    expect(getExtensionPanelState(scope, first)).toBeUndefined()
    expect(getExtensionPanelState(scope, second)).toEqual({ n: "2" })
    for (const other of others) expect(getExtensionPanelState(other, first)).toEqual({ n: other })
    // Closing the same tab again is a no-op.
    expect(evictExtensionPanelTab(scope, first)).toBe(0)

    evictExtensionPanelState("acme.demo")
  })
})

describe("opening a session extension panel", () => {
  const extensionID = "acme.open"
  const id = "main"
  const register = () => registerExtensionPanel({ extensionID, id, title: "Open", component: () => null })

  test("reveals and focuses the canonical tab, merges state in place, and leaves legacy tabs separate", () => {
    const disposePanel = register()
    const tab = extensionPanelTab({ extensionID, panelID: id, key: "turn 1" })
    const old = `${tab}&view=legacy`
    try {
      createRoot((dispose) => {
        const [layout, setLayout] = createStore({ active: old, all: [old], visible: false })
        const view = () =>
          createSessionTabs({
            tabs: () => ({ active: () => layout.active, all: () => layout.all }),
            pathFromTab: () => undefined,
            normalizeTab: (value) => value,
          })
        const state = () => getExtensionPanelState(scope, tab)
        const open = (key: string, patch?: Record<string, string>) =>
          openSessionExtensionPanel({
            extensionID,
            id,
            options: { key, state: patch },
            scope,
            available: true,
            selectTab(value) {
              expect(getExtensionPanelState(scope, value)).toMatchObject(patch ?? {})
              if (!layout.all.includes(value)) setLayout("all", [...layout.all, value])
              setLayout("active", value)
            },
            reveal: () => setLayout("visible", true),
          })

        patchExtensionPanelState(scope, old, { count: "1" })
        open("turn 1", { resultID: "R1", filter: "all" })
        expect(layout.visible).toBe(true)
        expect(view().activeTab()).toBe(tab)
        expect(state()).toEqual({ resultID: "R1", filter: "all" })
        patchExtensionPanelState(scope, tab, { filter: "selected" })
        open("turn 1", { resultID: "R2" })
        open("turn 1")
        expect(view().openedTabs()).toEqual([old, tab])
        expect(state()).toEqual({ resultID: "R2", filter: "selected" })
        expect(getExtensionPanelState(scope, old)).toEqual({ view: "legacy", count: "1" })
        expect(parseExtensionPanelTab(tab)?.key).toBe("turn 1")
        expect(parseExtensionPanelTab(tab)?.state).toEqual({})

        open("turn 2", { resultID: "R3" })
        expect(view().activeTab()).toBe(extensionPanelTab({ extensionID, panelID: id, key: "turn 2" }))
        expect(state()?.resultID).toBe("R2")
        dispose()
      })
    } finally {
      disposePanel()
      evictExtensionPanelState(extensionID)
    }
  })

  test("does not change state, selection or visibility for invalid and unavailable requests", () => {
    const disposePanel = register()
    const tab = extensionPanelTab({ extensionID, panelID: id, key: "turn" })
    const input: Parameters<typeof openSessionExtensionPanel>[0] = {
      extensionID,
      id,
      options: { key: "turn", state: { resultID: "new" } },
      scope,
      available: true,
      selectTab: () => {
        throw new Error("unexpected selection")
      },
      reveal: () => {
        throw new Error("unexpected reveal")
      },
    }
    try {
      patchExtensionPanelState(scope, tab, { resultID: "old" })
      for (const request of [
        { ...input, id: "missing" },
        { ...input, extensionID: "acme.other" },
        { ...input, options: { key: "" } },
        { ...input, options: { key: "\ud800" } },
        { ...input, options: { key: "turn", state: { resultID: 1 as unknown as string } } },
      ]) {
        expect(() => openSessionExtensionPanel(request)).toThrow(expect.objectContaining({ name: "InvalidPanelError" }))
      }
      expect(() => openSessionExtensionPanel({ ...input, available: false })).toThrow(
        expect.objectContaining({ name: "PanelUnavailableError" }),
      )
      expect(getExtensionPanelState(scope, tab)).toEqual({ resultID: "old" })
    } finally {
      disposePanel()
      evictExtensionPanelState(extensionID)
    }
  })
})

describe("createSessionTabs with extension panel tabs", () => {
  test("keeps an opened extension panel tab active", () => {
    createRoot((dispose) => {
      const [state] = createStore({
        active: "ext://acme.demo/main" as string | undefined,
        all: ["file://src/a.ts", "ext://acme.demo/main"],
      })
      const tabs = createMemo(() => ({ active: () => state.active, all: () => state.all }))
      const result = createSessionTabs({
        tabs,
        pathFromTab: (tab) => (tab.startsWith("file://") ? tab.slice("file://".length) : undefined),
        normalizeTab: (tab) => tab,
      })

      expect(result.openedTabs()).toEqual(["file://src/a.ts", "ext://acme.demo/main"])
      expect(result.activeTab()).toBe("ext://acme.demo/main")
      expect(result.activeFileTab()).toBe("ext://acme.demo/main")
      dispose()
    })
  })

  test("falls back when the active extension panel tab is not opened", () => {
    createRoot((dispose) => {
      const [state] = createStore({
        active: "ext://acme.demo/main" as string | undefined,
        all: ["file://src/a.ts"],
      })
      const tabs = createMemo(() => ({ active: () => state.active, all: () => state.all }))
      const result = createSessionTabs({
        tabs,
        pathFromTab: (tab) => (tab.startsWith("file://") ? tab.slice("file://".length) : undefined),
        normalizeTab: (tab) => tab,
      })

      expect(result.activeTab()).toBe("file://src/a.ts")
      dispose()
    })
  })
})
