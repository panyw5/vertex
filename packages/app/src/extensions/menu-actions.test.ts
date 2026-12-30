import { describe, expect, mock, test } from "bun:test"
import { createRoot, getOwner } from "solid-js"
import { ExtensionActivationManager } from "./activation"
import type { MenuInvocation, MenuTarget, WebExtensionContext } from "./context"
import {
  createMenuActionManager,
  isSessionTargetCurrent,
  normalizeLineNumber,
  normalizeRelativeMenuPath,
} from "./menu-actions"
import type { Disposable, ExtensionInfo } from "./types"

const extensionID = "acme.menu-tools"
const id = "copy-relative"
const scope = "file-tab:server:session-1"
const abort = { name: "AbortError" }

function makeManifest(overrides: Partial<ExtensionInfo> = {}): ExtensionInfo {
  return {
    id: extensionID,
    version: "1.0.0",
    displayName: "Menu Tools",
    enabled: true,
    state: "ready",
    activation: [],
    contributes: {
      menus: [{ id, title: "Copy relative path", icon: "copy", targets: ["file"] }],
    },
    web: { base: "http://localhost/assets/", entry: "index.js", styles: [], apiVersion: 1 },
    ...overrides,
  }
}

function fixture(activate: (ctx: WebExtensionContext) => unknown, manifestOverrides?: Partial<ExtensionInfo>) {
  const menus = createMenuActionManager()
  const manifest = makeManifest(manifestOverrides)
  const importModule = mock(async () => ({ default: { id: manifest.id, apiVersion: 1, activate } }))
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
      registerMenuAction: (item, action, valid) => menus.register(item.id, action, valid),
      onActivationFailed: menus.activationFailed,
      callRpc: async () => undefined,
      listenEvents: () => noop,
      readSetting: () => undefined,
      updateSettings: async () => {},
    })
    const define = (item = manifest) =>
      menus.define(item, {
        available: () => true,
        activate: () => manager.activate(item),
      })
    define()
    const defaultTarget: MenuTarget = {
      kind: "file",
      directory: "/workspace",
      path: "src/app.ts",
      sessionID: "session-1",
    }
    const run = (input?: Partial<Parameters<typeof menus.runMenu>[0]>) =>
      menus.runMenu({
        scope,
        extensionID: manifest.id,
        id,
        target: defaultTarget,
        valid: () => true,
        ...input,
      })
    const unload = () => {
      menus.remove(manifest.id)
      return manager.deactivate(manifest.id)
    }
    const close = async () => {
      await unload()
      dispose()
    }
    return { menus, manifest, importModule, run, define, unload, close }
  })
}

describe("menu-actions", () => {
  test("list filters by target kind, enabled/ready/web eligibility, ignores unknown targets, and sorts by extension name", () => {
    const menus = createMenuActionManager()
    const hooks = { available: () => true, activate: async () => {} }

    menus.define(
      makeManifest({
        id: "z.ext",
        displayName: "Zeta",
        contributes: {
          menus: [
            { id: "second", title: "Second", targets: ["file", "unknown-future"] },
            { id: "first", title: "First", targets: ["file"] },
            { id: "future-only", title: "Future only", targets: ["selection"] },
          ],
        },
      }),
      hooks,
    )
    menus.define(
      makeManifest({
        id: "a.ext",
        displayName: "Alpha",
        contributes: {
          menus: [
            { id: "file-item", title: "Alpha File", icon: "file", targets: ["file"] },
            { id: "session-item", title: "Alpha Session", targets: ["session"] },
          ],
        },
      }),
      hooks,
    )
    // Ineligible manifests must never appear.
    menus.define(makeManifest({ id: "disabled.ext", displayName: "Disabled", enabled: false }), hooks)
    menus.define(makeManifest({ id: "errored.ext", displayName: "Errored", state: "error" }), hooks)
    menus.define(
      makeManifest({
        id: "server-only.ext",
        displayName: "Server Only",
        web: { base: "http://localhost/assets/", styles: [], apiVersion: 1 },
      }),
      hooks,
    )
    menus.define(makeManifest({ id: "no-web.ext", displayName: "No Web", web: undefined }), hooks)

    expect(menus.menuActions("file")).toEqual([
      { extensionID: "a.ext", extensionName: "Alpha", id: "file-item", title: "Alpha File", icon: "file" },
      { extensionID: "z.ext", extensionName: "Zeta", id: "second", title: "Second" },
      { extensionID: "z.ext", extensionName: "Zeta", id: "first", title: "First" },
    ])
    expect(menus.menuActions("session")).toEqual([
      { extensionID: "a.ext", extensionName: "Alpha", id: "session-item", title: "Alpha Session" },
    ])
  })

  test("listing is lazy; duplicate clicks on the same target are deduplicated while distinct targets run concurrently", async () => {
    const gate = Promise.withResolvers<void>()
    const seen: MenuInvocation[] = []
    const run = mock((input: MenuInvocation) => {
      seen.push(input)
    })
    const host = fixture(async (ctx) => {
      await gate.promise
      ctx.menus!.register({ id, run })
    })

    expect(host.menus.menuActions("file")).toEqual([
      { extensionID, extensionName: "Menu Tools", id, title: "Copy relative path", icon: "copy" },
    ])
    expect(host.importModule).not.toHaveBeenCalled()

    const targetA: MenuTarget = { kind: "file", directory: "/workspace", path: "src/a.ts", line: 10, endLine: 12 }
    const targetB: MenuTarget = { kind: "file", directory: "/workspace", path: "src/b.ts" }
    const first = host.run({ target: targetA })
    const duplicate = host.run({ target: targetA })
    const second = host.run({ target: targetB })
    await duplicate
    expect(host.importModule).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()

    gate.resolve()
    await Promise.all([first, second])
    expect(run).toHaveBeenCalledTimes(2)
    expect(Object.isFrozen(seen[0]!.target)).toBe(true)
    expect(seen.map((item) => item.target)).toEqual([targetA, targetB])

    await host.run({ target: targetA })
    expect(host.importModule).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(3)
    await host.close()
  })

  test.each(["dispose", "unload"] as const)("%s aborts in-flight work and removes the menu entry", async (mode) => {
    const started = Promise.withResolvers<MenuInvocation>()
    const release = Promise.withResolvers<void>()
    let registration!: Disposable
    let context!: WebExtensionContext
    const host = fixture((ctx) => {
      context = ctx
      registration = ctx.menus!.register({
        id,
        run(input) {
          started.resolve(input)
          return release.promise
        },
      })
    })

    const pending = host.run()
    const invocation = await started.promise
    const settled = pending.catch((error: unknown) => error)

    if (mode === "dispose") registration.dispose()
    else {
      await host.unload()
      expect(() => context.menus!.register({ id, run() {} })).toThrow("stale")
    }

    expect(invocation.signal.aborted).toBe(true)
    expect(host.menus.menuActions("file")).toEqual([])
    expect(await settled).toMatchObject(abort)
    release.resolve()
    await host.close()
  })

  test("discards late results and errors when the target becomes stale during activation or execution", async () => {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let valid = true
    const run = mock(async () => {
      started.resolve()
      await gate.promise
      throw new Error("late error after stale")
    })
    const host = fixture((ctx) => {
      ctx.menus!.register({ id, run })
    })

    // 1. Stale before activation never invokes handler.
    valid = false
    await expect(host.run({ valid: () => valid })).rejects.toMatchObject(abort)
    expect(host.importModule).not.toHaveBeenCalled()

    // 2. Becomes stale during execution: late error is converted to AbortError.
    valid = true
    const pending = host.run({ valid: () => valid })
    await started.promise
    valid = false
    gate.resolve()
    await expect(pending).rejects.toMatchObject(abort)
    await host.close()
  })

  test("rejects undeclared menu ids and rolls back failed activation for retry", async () => {
    const failure = new Error("activation failed")
    let attempt = 0
    const run = mock(() => {})
    const host = fixture((ctx) => {
      expect(() => ctx.menus!.register({ id: "undeclared", run() {} })).toThrow("undeclared menu action")
      ctx.menus!.register({ id, run })
      expect(() => ctx.menus!.register({ id, run() {} })).toThrow("Duplicate menu action")
      if (++attempt === 1) throw failure
    })

    await expect(host.run({ id: "undeclared" })).rejects.toThrow("Undeclared menu action")
    expect(host.importModule).not.toHaveBeenCalled()

    await expect(host.run()).rejects.toBe(failure)
    expect(host.menus.menuActions("file")).toHaveLength(1)

    await host.run()
    expect(run).toHaveBeenCalledTimes(1)
    await host.close()
  })

  test("normalizes relative paths with forward slashes and rejects paths outside directory", () => {
    expect(normalizeRelativeMenuPath("/workspace", "src/app.ts")).toBe("src/app.ts")
    expect(normalizeRelativeMenuPath("/workspace", "./src/./sub/../app.ts")).toBe("src/app.ts")
    expect(normalizeRelativeMenuPath("/workspace", "/workspace/src/app.ts")).toBe("src/app.ts")
    expect(normalizeRelativeMenuPath("C:\\repo", "C:\\repo\\src\\app.ts")).toBe("src/app.ts")
    expect(normalizeRelativeMenuPath("C:\\repo", "c:/repo/src\\app.ts")).toBe("src/app.ts")
    expect(normalizeRelativeMenuPath("C:\\repo", "src\\nested\\app.ts")).toBe("src/nested/app.ts")
    expect(normalizeRelativeMenuPath("/", "/etc/hosts")).toBe("etc/hosts")

    // Outside directory / invalid
    expect(normalizeRelativeMenuPath("/workspace", "../secret.txt")).toBeUndefined()
    expect(normalizeRelativeMenuPath("/workspace", "a/../../secret.txt")).toBeUndefined()
    expect(normalizeRelativeMenuPath("/workspace", "/workspace-other/a.ts")).toBeUndefined()
    expect(normalizeRelativeMenuPath("/workspace", "/etc/passwd")).toBeUndefined()
    expect(normalizeRelativeMenuPath("/workspace", "~/notes.md")).toBeUndefined()
    expect(normalizeRelativeMenuPath("/workspace", ".")).toBeUndefined()
    expect(normalizeRelativeMenuPath("/workspace", "")).toBeUndefined()
    expect(normalizeRelativeMenuPath("C:\\repo", "D:\\other\\a.ts")).toBeUndefined()

    // 1-based line numbers
    expect(normalizeLineNumber(1)).toBe(1)
    expect(normalizeLineNumber(42.9)).toBe(42)
    expect(normalizeLineNumber(0)).toBeUndefined()
    expect(normalizeLineNumber(-3)).toBeUndefined()
    expect(normalizeLineNumber(Number.NaN)).toBeUndefined()
    expect(normalizeLineNumber(undefined)).toBeUndefined()
  })

  test("isSessionTargetCurrent validates loaded, archived, deleted, and cold background sessions", () => {
    expect(isSessionTargetCurrent({ session: { time: {} }, sessionsReady: true, hadSessionRecord: true })).toBe(true)
    expect(
      isSessionTargetCurrent({ session: { time: { archived: 123 } }, sessionsReady: true, hadSessionRecord: true }),
    ).toBe(false)
    expect(isSessionTargetCurrent({ session: undefined, sessionsReady: true, hadSessionRecord: false })).toBe(false)
    expect(isSessionTargetCurrent({ session: undefined, sessionsReady: false, hadSessionRecord: true })).toBe(false)
    // Cold background tab directory not loaded yet: still valid while tab remains in bar.
    expect(isSessionTargetCurrent({ session: undefined, sessionsReady: false, hadSessionRecord: false })).toBe(true)
  })
})
