import { describe, expect, mock, test } from "bun:test"
import { createRoot, getOwner } from "solid-js"
import { isServer } from "solid-js/web"
import { ExtensionActivationManager, missingContributions, type MissingContribution } from "./activation"
import { createAnswerActionManager } from "./answer-actions"
import { createCodeFences } from "./code-fences"
import {
  getCompletion,
  queryCompletions,
  registerCompletion,
  type CompletionQuery,
} from "./completion-registry"
import { createComposerActionManager } from "./composer-actions"
import type { WebExtensionContext } from "./context"
import { createMenuActionManager } from "./menu-actions"
import type { ExtensionInfo } from "./types"

const extensionID = "acme.mixed-suite"
const scope = "server/project/session-1"

const mixedManifest = (): ExtensionInfo => ({
  id: extensionID,
  version: "1.0.0",
  displayName: "Mixed Suite",
  enabled: true,
  state: "ready",
  activation: [
    "onPanel:formulas",
    "onCompletion:latex",
  ],
  contributes: {
    panels: [{ id: "formulas", title: "Formulas" }],
    answerActions: [{ id: "extract", title: "Extract formulas" }],
    composerActions: [{ id: "template", title: "Insert template" }],
    menus: [{ id: "copy-path", title: "Copy relative path", icon: "copy", targets: ["file", "session"] }],
    codeFences: [{ id: "chart", title: "Chart preview", languages: ["chart"] }],
    completions: [{ id: "latex", title: "LaTeX completion" }],
  },
  web: {
    base: "http://127.0.0.1:4096/asset/",
    entry: "index.js",
    styles: ["http://127.0.0.1:4096/asset/index.css"],
    apiVersion: 1,
  },
})

function setupMixedHost(activate: (ctx: WebExtensionContext) => unknown) {
  const manifest = mixedManifest()
  const answers = createAnswerActionManager()
  const composers = createComposerActionManager()
  const menus = createMenuActionManager()
  const panels = new Map<string, () => boolean>()
  const reportedMissing: MissingContribution[][] = []
  const styleEvents: string[] = []
  const fenceEvents: string[] = []
  const importModule = mock(async () => ({
    default: { id: extensionID, apiVersion: 1 as const, activate },
  }))
  const noop = () => {}

  return createRoot((dispose) => {
    const owner = getOwner()!
    let disposed = false
    const available = () => !disposed
    const fences = createCodeFences({
      owner,
      disabled: () => false,
      active: (id) => manager.active(id),
      failed: () => false,
      activate: (id) => activateByID(id),
      label: (key) => key,
    })

    const manager = new ExtensionActivationManager({
      hostOwner: owner,
      importModule,
      addStyle: async () => {
        styleEvents.push("add")
        return () => styleEvents.push("remove")
      },
      registerViewer: () => noop,
      registerToolRenderer: () => noop,
      registerCommand: () => noop,
      registerPanel: (_manifest, panel, valid) => {
        panels.set(panel.id, valid)
        return () => {
          if (panels.get(panel.id) === valid) panels.delete(panel.id)
        }
      },
      registerAnswerAction: (item, action, valid) => answers.register(item.id, action, valid),
      registerComposerAction: (item, action, valid) => composers.register(item.id, action, valid),
      registerMenuAction: (item, action, valid) => menus.register(item.id, action, valid),
      registerCodeFence: (item, contribution, valid) => {
        fenceEvents.push(`add:${contribution.id}`)
        const disposeFence = fences.register(item, contribution, valid)
        return () => {
          fenceEvents.push(`remove:${contribution.id}`)
          disposeFence()
        }
      },
      registerCompletion: (item, contribution) =>
        registerCompletion({
          extensionID: item.id,
          id: contribution.id,
          title: item.contributes.completions?.find((entry) => entry.id === contribution.id)?.title ?? contribution.id,
          match: contribution.match,
        }),
      onActivationFailed: (id) => {
        answers.activationFailed(id)
        composers.activationFailed(id)
        menus.activationFailed(id)
      },
      onMissingContributions: (_manifest, missing) => reportedMissing.push(missing),
      callRpc: async () => undefined,
      listenEvents: () => noop,
      readSetting: () => undefined,
      updateSettings: async () => {},
    })

    const activateByID = async (id: string) => {
      const finish = fences.captureActivation(id)
      try {
        await manager.activate(manifest)
        finish("ready")
      } catch (error) {
        finish("failed")
        throw error
      }
    }

    // Mirror ExtensionHostProvider.registerPlaceholders for all four chains.
    fences.define(manifest)
    answers.define(manifest, {
      available,
      activate: () => activateByID(manifest.id),
      panelRegistered: (id) => panels.get(id)?.() ?? false,
    })
    composers.define(manifest, {
      available,
      activate: () => activateByID(manifest.id),
    })
    menus.define(manifest, {
      available,
      activate: () => activateByID(manifest.id),
    })
    const placeholderCompletion = {
      extensionID: manifest.id,
      id: "latex",
      title: "LaTeX completion",
      match: async (query: CompletionQuery) => {
        await activateByID(manifest.id)
        const live = getCompletion(manifest.id, "latex")
        if (!live || live === placeholderCompletion) return undefined
        return live.match(query)
      },
    }
    const disposeCompletionPlaceholder = registerCompletion(placeholderCompletion)

    const teardown = async () => {
      if (disposed) return
      disposed = true
      answers.remove(manifest.id)
      composers.remove(manifest.id)
      menus.remove(manifest.id)
      fences.remove(manifest.id)
      await manager.deactivate(manifest.id)
      disposeCompletionPlaceholder()
      dispose()
    }

    return {
      manifest,
      answers,
      composers,
      menus,
      fences,
      manager,
      importModule,
      reportedMissing,
      styleEvents,
      fenceEvents,
      teardown,
    }
  })
}

describe("mixed extension capabilities integration", () => {
  test("single extension combines completions, answerActions, composerActions, menus and codeFences through activation and teardown", async () => {
    const cleaned = mock(() => {})
    const openedPanels: Array<{ id: string; key: string; state?: Record<string, string> }> = []
    const insertedTexts: string[] = []
    const menuTargets: unknown[] = []

    const host = setupMixedHost((ctx) => {
      ctx.panels.register({ id: "formulas", component: () => null })
      ctx.answerActions?.register({
        id: "extract",
        async run({ text, turnID, panels }) {
          await panels.open("formulas", { key: turnID, state: { excerpt: text.trim() } })
        },
      })
      ctx.composerActions?.register({
        id: "template",
        async run({ composer }) {
          await composer.insertText("$$E=mc^2$$")
        },
      })
      ctx.menus?.register({
        id: "copy-path",
        run({ target }) {
          menuTargets.push(target)
        },
      })
      ctx.codeFences?.register({
        id: "chart",
        component: (props) => `${props.language}:${props.code}`,
      })
      ctx.completions.register({
        id: "latex",
        match(query) {
          if (!query.text.slice(0, query.caret).endsWith("\\fr")) return null
          return {
            items: [{ key: "frac", label: "\\frac", detail: "Fraction" }],
            accept: () => ({
              start: query.caret - 3,
              end: query.caret,
              text: "\\frac{}{}",
              stops: [
                { start: 6, end: 6 },
                { start: 8, end: 8 },
              ],
            }),
          }
        },
      })
      return cleaned
    })

    try {
      // 1. Placeholders are registered lazily without loading the extension module.
      expect(host.importModule).toHaveBeenCalledTimes(0)
      expect(host.answers.answerActions().map((item) => item.id)).toEqual(["extract"])
      expect(host.composers.composerActions().map((item) => item.id)).toEqual(["template"])
      expect(host.menus.menuActions("file").map((item) => item.id)).toEqual(["copy-path"])
      expect(host.menus.menuActions("session").map((item) => item.id)).toEqual(["copy-path"])
      if (!isServer) expect(host.fences.resolver.resolve("chart")).toBeDefined()
      expect(getCompletion(extensionID, "latex")).toBeDefined()

      // 2. Querying completion lazily activates the extension once and serves live completion.
      const match = await queryCompletions({
        text: "See \\fr",
        caret: 7,
        surface: "prompt",
        locale: "en",
      })
      expect(host.importModule).toHaveBeenCalledTimes(1)
      expect(host.reportedMissing).toEqual([])
      expect(match?.entry.extensionID).toBe(extensionID)
      expect(match?.result.items).toEqual([{ key: "frac", label: "\\frac", detail: "Fraction" }])
      expect(match?.result.accept(match.result.items[0]!)).toEqual({
        start: 4,
        end: 7,
        text: "\\frac{}{}",
        stops: [
          { start: 6, end: 6 },
          { start: 8, end: 8 },
        ],
      })

      // 3. Answer action reuses the activated extension and opens its declared panel.
      await host.answers.runAnswer({
        scope,
        extensionID,
        id: "extract",
        turnID: "turn-42",
        sessionID: "session-1",
        directory: "/workspace",
        text: "  a^2 + b^2 = c^2  ",
        valid: () => true,
        open: (id, options) => openedPanels.push({ id, ...options }),
      })
      expect(host.importModule).toHaveBeenCalledTimes(1)
      expect(openedPanels).toEqual([{ id: "formulas", key: "turn-42", state: { excerpt: "a^2 + b^2 = c^2" } }])

      // 4. Composer action reuses the activated extension and inserts text once.
      await host.composers.runComposer({
        scope,
        extensionID,
        id: "template",
        directory: "/workspace",
        sessionID: "session-1",
        valid: () => true,
        insertText: (text) => insertedTexts.push(text),
      })
      expect(insertedTexts).toEqual(["$$E=mc^2$$"])

      // 4b. Menu action reuses the activated extension and receives the frozen target snapshot.
      await host.menus.runMenu({
        scope,
        extensionID,
        id: "copy-path",
        target: { kind: "file", directory: "/workspace", path: "src/app.ts", sessionID: "session-1" },
        valid: () => true,
      })
      expect(host.importModule).toHaveBeenCalledTimes(1)
      expect(menuTargets).toEqual([{ kind: "file", directory: "/workspace", path: "src/app.ts", sessionID: "session-1" }])

      // 5. Code fence registration is active and mounts cleanly in browser mode.
      expect(host.fenceEvents).toEqual(["add:chart"])
      if (!isServer && typeof document !== "undefined") {
        const renderer = host.fences.resolver.resolve("CHART")
        expect(renderer).toBeDefined()
        const container = document.createElement("div")
        const report = { failed: mock(() => {}), recovered: mock(() => {}) }
        const unmount = renderer!(container, { language: "CHART", code: "x -> y" }, report)
        expect(container.textContent).toBe("chart:x -> y")
        unmount()
      }

      // 6. Teardown cleanly disposes every contribution surface and style.
      await host.teardown()
      expect(cleaned).toHaveBeenCalledTimes(1)
      expect(host.styleEvents).toEqual(["add", "remove"])
      expect(host.fenceEvents).toEqual(["add:chart", "remove:chart"])
      expect(host.answers.answerActions()).toEqual([])
      expect(host.composers.composerActions()).toEqual([])
      expect(host.menus.menuActions("file")).toEqual([])
      expect(host.menus.menuActions("session")).toEqual([])
      if (!isServer) expect(host.fences.resolver.resolve("chart")).toBeUndefined()
      expect(getCompletion(extensionID, "latex")).toBeUndefined()
      expect(
        await queryCompletions({
          text: "See \\fr",
          caret: 7,
          surface: "prompt",
          locale: "en",
        }),
      ).toBeUndefined()
    } finally {
      await host.teardown()
    }
  })

  test("missingContributions audits answerActions, composerActions, menus, codeFences and completions together", () => {
    const manifest = mixedManifest()
    const missing = missingContributions(manifest, {
      fileViewers: new Set(),
      toolRenderers: new Set(),
      panels: new Set(["formulas"]),
      commands: new Set(),
      answerActions: new Set(),
      composerActions: new Set(["template"]),
      menus: new Set(),
      statusItems: new Set(),
      codeFences: new Set(),
      completions: new Set(),
    })
    expect(missing).toEqual([
      { kind: "answerActions", id: "extract" },
      { kind: "menus", id: "copy-path" },
      { kind: "codeFences", id: "chart" },
      { kind: "completions", id: "latex" },
    ])
  })
})
