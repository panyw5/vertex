import { describe, expect, spyOn, test } from "bun:test"
import { rejects } from "node:assert/strict"
import path from "node:path"
import { mkdir } from "node:fs/promises"
import * as Log from "@opencode-ai/core/util/log"
import { tmpdir } from "../fixture/fixture"
import { extensionPackage } from "./fixture"
import { CompatibilityError, load } from "../../src/extension/manifest"
import { PERMISSIONS } from "../../src/extension/schema"

describe("extension manifest", () => {
  test("loads a valid web extension and computes safe relative assets", async () => {
    await using tmp = await tmpdir()
    const root = await extensionPackage(tmp.path, {
      styles: ["dist/web/index.css"],
      icon: "dist/web/icon.svg",
      webExport: { import: "./dist/web/index.js" },
    })

    const manifest = await load(root)
    expect(manifest.id).toBe("test.extension")
    expect(manifest.entry).toBe("index.js")
    expect(manifest.styles).toEqual(["index.css"])
    expect(manifest.icon).toBe("icon.svg")
    expect(manifest.contributes.answerActions).toBeUndefined()
    expect(manifest.contributes.composerActions).toBeUndefined()
    expect(manifest.contributes).not.toHaveProperty("codeFences")
    expect(manifest.versionSegment).toMatch(/^1\.2\.3-[a-f0-9]{12}$/)
  })

  test("preserves optional viewer content ownership and rejects unknown values", async () => {
    await using tmp = await tmpdir()
    for (const content of [undefined, "text", "self"] as const) {
      const root = await extensionPackage(tmp.path, {
        id: `test.content-${content ?? "legacy"}`,
        fileViewers: [{ id: "hello", title: "Hello", extensions: ["hello"], ...(content ? { content } : {}) }],
      })
      expect((await load(root)).contributes.fileViewers?.[0].content).toBe(content)
    }
    const invalid = await extensionPackage(tmp.path, {
      id: "test.content-invalid",
      fileViewers: [{ id: "hello", title: "Hello", extensions: ["hello"], content: "binary" }],
    })
    await expect(load(invalid)).rejects.toThrow()
  })

  test("loads answer actions in declaration order without new activation events", async () => {
    await using tmp = await tmpdir()
    const answerActions = [
      { id: "extract-formulas", title: "提取公式", icon: "unknown-icon" },
      { id: "copy-formulas", title: "复制公式" },
    ]
    const root = await extensionPackage(tmp.path, { activation: [], answerActions })

    const manifest = await load(root)
    expect(manifest.activation).toEqual([])
    expect(manifest.contributes.answerActions).toEqual(answerActions)
  })

  test("rejects duplicate answer action IDs", async () => {
    await using tmp = await tmpdir()
    const root = await extensionPackage(tmp.path, {
      answerActions: [
        { id: "extract-formulas", title: "提取公式" },
        { id: "extract-formulas", title: "重新提取公式" },
      ],
    })

    await expect(load(root)).rejects.toThrow("duplicate answer action id: extract-formulas")
  })

  test("loads composer actions in order with IDs scoped to their contribution kind", async () => {
    await using tmp = await tmpdir()
    const composerActions = [
      { id: "insert-formula", title: "插入公式", icon: "unknown-icon" },
      { id: "format-draft", title: "格式化草稿" },
    ]
    const root = await extensionPackage(tmp.path, {
      activation: [],
      answerActions: [{ id: "insert-formula", title: "插入公式" }],
      composerActions,
    })

    const manifest = await load(root)
    expect(manifest.activation).toEqual([])
    expect(manifest.contributes.composerActions).toEqual(composerActions)
  })

  test("rejects duplicate composer action IDs", async () => {
    await using tmp = await tmpdir()
    const root = await extensionPackage(tmp.path, {
      composerActions: [
        { id: "insert-formula", title: "插入公式" },
        { id: "insert-formula", title: "再次插入公式" },
      ],
    })

    await rejects(load(root), /duplicate composer action id: insert-formula/)
  })

  test("rejects duplicate code fence IDs", async () => {
    await using tmp = await tmpdir()
    const root = await extensionPackage(tmp.path, {
      codeFences: [
        { id: "chart", title: "Chart", languages: ["chart"] },
        { id: "chart", title: "Graph", languages: ["graph"] },
      ],
    })

    await rejects(load(root), /duplicate code fence id: chart/)
  })

  test("rejects duplicate code fence languages within and across entries", async () => {
    await using tmp = await tmpdir()
    const chart = { id: "chart", title: "Chart", languages: ["chart"] }
    const within = await extensionPackage(tmp.path, {
      id: "test.within",
      codeFences: [{ ...chart, languages: ["chart", "chart"] }],
    })
    const across = await extensionPackage(tmp.path, {
      id: "test.across",
      codeFences: [chart, { id: "graph", title: "Graph", languages: ["graph", "chart"] }],
    })

    await rejects(load(within), /duplicate code fence language: chart/)
    await rejects(load(across), /duplicate code fence language: chart/)
  })

  test("loads answer actions, composer actions, code fences and completions from one manifest", async () => {
    await using tmp = await tmpdir()
    // The same contribution id is reused across the four kinds on purpose:
    // actions and code fences use per-kind namespaces, completions share the
    // viewer/command/panel namespace, so none of these collide.
    const contributes = {
      answerActions: [
        { id: "formula", title: "提取公式", icon: "sigma" },
        { id: "copy", title: "复制公式" },
      ],
      composerActions: [{ id: "formula", title: "插入公式" }],
      codeFences: [
        { id: "formula", title: "公式预览", languages: ["latex", "tex"] },
        { id: "chart", title: "图表预览", languages: ["chart"] },
      ],
      completions: [{ id: "formula", title: "LaTeX" }],
    }
    const root = await extensionPackage(tmp.path, {
      id: "test.formulas",
      activation: ["onCompletion:formula"],
      fileViewers: null,
      ...contributes,
    })

    const manifest = await load(root)
    expect(manifest.activation).toEqual(["onCompletion:formula"])
    expect(manifest.contributes).toEqual(contributes)

    const clash = await extensionPackage(tmp.path, {
      id: "test.formulas-clash",
      activation: [],
      fileViewers: null,
      commands: [{ id: "formula", title: "Formula" }],
      ...contributes,
    })
    await rejects(load(clash), /duplicate completion id: formula/)
  })

  test("loads menus with IDs scoped to their own contribution kind", async () => {
    await using tmp = await tmpdir()
    const menus = [
      { id: "hello", title: "复制相对路径", icon: "copy", targets: ["file"] },
      { id: "pin", title: "固定", targets: ["session", "file"] },
    ]
    const root = await extensionPackage(tmp.path, {
      answerActions: [{ id: "pin", title: "固定回答" }],
      commands: [{ id: "pin", title: "Pin" }],
      menus,
    })

    const manifest = await load(root)
    expect(manifest.contributes.menus).toEqual(menus)
    expect(manifest.warnings).toEqual([])
  })

  test("rejects duplicate menu IDs and duplicate targets", async () => {
    await using tmp = await tmpdir()
    const ids = await extensionPackage(tmp.path, {
      id: "test.menu-ids",
      menus: [
        { id: "copy", title: "复制", targets: ["file"] },
        { id: "copy", title: "再复制", targets: ["session"] },
      ],
    })
    const targets = await extensionPackage(tmp.path, {
      id: "test.menu-targets",
      menus: [{ id: "copy", title: "复制", targets: ["file", "file"] }],
    })
    const unknownTargets = await extensionPackage(tmp.path, {
      id: "test.menu-unknown-targets",
      menus: [{ id: "copy", title: "复制", targets: ["terminal", "terminal"] }],
    })

    await rejects(load(ids), /duplicate menu id: copy/)
    await rejects(load(targets), /menu copy has duplicate target: file/)
    await rejects(load(unknownTargets), /menu copy has duplicate target: terminal/)
  })

  test("rejects empty target lists and more than 16 menus", async () => {
    await using tmp = await tmpdir()
    const empty = await extensionPackage(tmp.path, {
      id: "test.menu-empty",
      menus: [{ id: "copy", title: "复制", targets: [] }],
    })
    const many = await extensionPackage(tmp.path, {
      id: "test.menu-many",
      menus: Array.from({ length: 17 }, (_, index) => ({ id: `m${index}`, title: "M", targets: ["file"] })),
    })

    await expect(load(empty)).rejects.toThrow()
    await expect(load(many)).rejects.toThrow()
  })

  test("warns on unknown menu targets without blocking load", async () => {
    await using tmp = await tmpdir()
    const warn = spyOn(Log.create({ service: "extension" }), "warn")
    const unknown = () => warn.mock.calls.filter(([message]) => message === "extension menu declares an unknown target")
    try {
      const menus = [
        { id: "copy", title: "复制", targets: ["file", "terminal"] },
        { id: "share", title: "分享", targets: ["terminal", "session", "diff"] },
      ]
      const root = await extensionPackage(tmp.path, { id: "test.menu-future", menus })
      const manifest = await load(root)
      expect(manifest.contributes.menus).toEqual(menus)
      expect(manifest.warnings).toEqual(["menus.target:terminal", "menus.target:diff"])
      expect(unknown()).toEqual([
        ["extension menu declares an unknown target", { extension: "test.menu-future", target: "terminal" }],
        ["extension menu declares an unknown target", { extension: "test.menu-future", target: "diff" }],
      ])
    } finally {
      warn.mockRestore()
    }
  })

  test("loads status items whose command references a declared command", async () => {
    await using tmp = await tmpdir()
    const statusItems = [
      { id: "kernels", title: "WolframScript 内核", command: "show-kernels" },
      { id: "show-kernels", title: "同名不冲突" },
    ]
    const root = await extensionPackage(tmp.path, {
      id: "test.status-items",
      commands: [{ id: "show-kernels", title: "Show kernels" }],
      statusItems,
    })
    const manifest = await load(root)
    expect(manifest.contributes.statusItems).toEqual(statusItems)
  })

  test("rejects duplicate, excessive, untitled and dangling status items", async () => {
    await using tmp = await tmpdir()
    const duplicate = await extensionPackage(tmp.path, {
      id: "test.status-duplicate",
      statusItems: [
        { id: "kernels", title: "A" },
        { id: "kernels", title: "B" },
      ],
    })
    const many = await extensionPackage(tmp.path, {
      id: "test.status-many",
      statusItems: Array.from({ length: 5 }, (_, index) => ({ id: `s${index}`, title: "S" })),
    })
    const untitled = await extensionPackage(tmp.path, {
      id: "test.status-untitled",
      statusItems: [{ id: "kernels", title: "" }],
    })
    const dangling = await extensionPackage(tmp.path, {
      id: "test.status-dangling",
      commands: [{ id: "other", title: "Other" }],
      statusItems: [{ id: "kernels", title: "内核", command: "show-kernels" }],
    })

    await rejects(load(duplicate), /duplicate status item id: kernels/)
    await expect(load(many)).rejects.toThrow()
    await expect(load(untitled)).rejects.toThrow()
    await rejects(load(dangling), /status item kernels references undeclared command: show-kernels/)
  })

  test("rejects ids, duplicate viewers, missing matchers and unknown activations", async () => {
    await using tmp = await tmpdir()
    const invalid = await extensionPackage(tmp.path, { id: "Invalid" })
    await expect(load(invalid)).rejects.toThrow()

    const dup = await extensionPackage(tmp.path, {
      id: "test.duplicate",
      fileViewers: [
        { id: "hello", title: "A", extensions: ["a"] },
        { id: "hello", title: "B", extensions: ["b"] },
      ],
    })
    await expect(load(dup)).rejects.toThrow("duplicate file viewer")

    const empty = await extensionPackage(tmp.path, {
      id: "test.empty",
      fileViewers: [{ id: "hello", title: "A" }],
    })
    await expect(load(empty)).rejects.toThrow("has no matchers")

    const unknown = await extensionPackage(tmp.path, {
      id: "test.unknown",
      activation: ["onFileViewer:missing"],
    })
    await expect(load(unknown)).rejects.toThrow("unknown file viewer")
  })

  test("rejects exports and assets outside the package or web root", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, "escape.js"), "export default {}")
    const escapedEntry = await extensionPackage(tmp.path, {
      id: "test.entry",
      webExport: "../escape.js",
    })
    await expect(load(escapedEntry)).rejects.toThrow("outside plugin directory")

    const escapedStyle = await extensionPackage(tmp.path, {
      id: "test.style",
      styles: ["dist/outside.css"],
    })
    await mkdir(path.join(escapedStyle, "dist"), { recursive: true })
    await Bun.write(path.join(escapedStyle, "dist/outside.css"), ".outside {}")
    await expect(load(escapedStyle)).rejects.toThrow("outside web root")
  })

  test("marks incompatible engine ranges with a dedicated error", async () => {
    await using tmp = await tmpdir()
    const root = await extensionPackage(tmp.path, { id: "test.incompatible", engines: ">=999.0.0" })
    await expect(load(root, { opencodeVersion: "1.18.49" })).rejects.toBeInstanceOf(CompatibilityError)
  })

  test("loads a server-only extension without web parts", async () => {
    await using tmp = await tmpdir()
    const root = await extensionPackage(tmp.path, {
      id: "test.server-only",
      webExport: null,
      webManifest: false,
      activation: null,
      fileViewers: null,
      serverEntry: "dist/server.js",
    })

    const manifest = await load(root)
    expect(manifest.serverEntry).toBe("dist/server.js")
    expect(manifest.entry).toBeUndefined()
    expect(manifest.styles).toEqual([])
    expect(manifest.versionSegment).toMatch(/^1\.2\.3-[a-f0-9]{12}$/)
    expect(manifest.webFingerprint).toMatch(/^[a-f0-9]{40}$/)
    expect(manifest.serverFingerprint).toMatch(/^[a-f0-9]{40}$/)
  })

  test("drops an unsupported web apiVersion but keeps the server part usable", async () => {
    await using tmp = await tmpdir()
    const warn = spyOn(Log.create({ service: "extension" }), "warn")
    const skipped = () =>
      warn.mock.calls.filter(([message]) => message === "extension web apiVersion is not supported; skipping web part")
    try {
      const root = await extensionPackage(tmp.path, {
        id: "test.web-v2",
        webApiVersion: 2,
        activation: ["onStartup"],
        fileViewers: null,
        serverEntry: "dist/server.js",
      })
      const manifest = await load(root)
      // The server part is unaffected; the web part degrades to "absent".
      expect(manifest.serverEntry).toBe("dist/server.js")
      expect(manifest.entry).toBeUndefined()
      expect(manifest.styles).toEqual([])
      expect(manifest.warnings).toEqual(["web.apiVersion:2"])
      expect(skipped()).toEqual([
        ["extension web apiVersion is not supported; skipping web part", { extension: "test.web-v2", apiVersion: 2 }],
      ])

      // A web-only package with an unsupported apiVersion still loads: the
      // extension simply has no usable web part (it is flagged by warnings).
      const webOnly = await extensionPackage(tmp.path, {
        id: "test.web-only-v2",
        webApiVersion: 2,
        activation: ["onStartup"],
        fileViewers: null,
      })
      const degraded = await load(webOnly)
      expect(degraded.entry).toBeUndefined()
      expect(degraded.serverEntry).toBeUndefined()
      expect(degraded.warnings).toEqual(["web.apiVersion:2"])

      // The supported version keeps the full web part and no warning.
      const supported = await extensionPackage(tmp.path, {
        id: "test.web-v1",
        activation: ["onStartup"],
        fileViewers: null,
      })
      const healthy = await load(supported)
      expect(healthy.entry).toBe("index.js")
      expect(healthy.warnings).toEqual([])

      // manifestVersion stays a hard reject.
      const bad = await extensionPackage(tmp.path, { id: "test.bad-version" })
      const json = await Bun.file(path.join(bad, "package.json")).json()
      json.opencode.manifestVersion = 2
      await Bun.write(path.join(bad, "package.json"), JSON.stringify(json, null, 2))
      await expect(load(bad)).rejects.toThrow()
    } finally {
      warn.mockRestore()
    }
  })

  test("warns on unknown permissions without blocking install", async () => {
    await using tmp = await tmpdir()
    // `service: "extension"` loggers are cached process-wide, so spying on the
    // shared instance observes manifest.ts's calls regardless of import order.
    const warn = spyOn(Log.create({ service: "extension" }), "warn")
    const unknown = () => warn.mock.calls.filter(([message]) => message === "extension declares an unknown permission")
    try {
      const root = await extensionPackage(tmp.path, {
        id: "test.unknown-permission",
        activation: ["onStartup"],
        fileViewers: null,
        permissions: ["fs:read", "unknown:thing", "unknown:thing"],
      })
      const manifest = await load(root)
      expect(manifest.permissions).toEqual(["fs:read", "unknown:thing"])
      expect(unknown()).toEqual([
        [
          "extension declares an unknown permission",
          { extension: "test.unknown-permission", permission: "unknown:thing" },
        ],
      ])

      // Every vocabulary entry is accepted silently.
      warn.mockClear()
      const known = await extensionPackage(tmp.path, {
        id: "test.known-permission",
        activation: ["onStartup"],
        fileViewers: null,
        permissions: [...PERMISSIONS],
      })
      expect((await load(known)).permissions).toEqual([...PERMISSIONS])
      expect(unknown()).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  test("requires at least one web or server entry", async () => {
    await using tmp = await tmpdir()
    const root = await extensionPackage(tmp.path, {
      id: "test.no-entry",
      webExport: null,
      webManifest: false,
      activation: null,
      fileViewers: null,
    })
    await expect(load(root)).rejects.toThrow('must expose exports["./web"] or exports["./server"]')
  })

  test("rejects web manifest and export inconsistencies", async () => {
    await using tmp = await tmpdir()
    const missingSection = await extensionPackage(tmp.path, {
      id: "test.web-no-manifest",
      webManifest: false,
      activation: null,
      fileViewers: null,
    })
    await expect(load(missingSection)).rejects.toThrow('requires opencode.web when exports["./web"]')

    const missingExport = await extensionPackage(tmp.path, {
      id: "test.web-no-export",
      webExport: null,
      activation: null,
      fileViewers: null,
      serverEntry: "dist/server.js",
    })
    await expect(load(missingExport)).rejects.toThrow("declares opencode.web but the package does not expose")
  })

  test("rejects a server entry outside the package directory", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, "escape.js"), "export default {}")
    const root = await extensionPackage(tmp.path, {
      id: "test.server-escape",
      webExport: null,
      webManifest: false,
      activation: null,
      fileViewers: null,
      serverEntry: "dist/server.js",
      serverExport: "../escape.js",
    })
    await expect(load(root)).rejects.toThrow("outside plugin directory")
  })

  test("keeps web and server fingerprints independent", async () => {
    await using tmp = await tmpdir()
    const root = await extensionPackage(tmp.path, { id: "test.fingerprints", serverEntry: "dist/server.js" })

    const before = await load(root)
    await Bun.write(path.join(root, "dist/server.js"), "export default { changed: true }\n")
    const after = await load(root)

    expect(after.versionSegment).toBe(before.versionSegment)
    expect(after.serverFingerprint).not.toBe(before.serverFingerprint)
    expect(after.webFingerprint).toBe(before.webFingerprint)
  })

  test("validates setting definitions", async () => {
    await using tmp = await tmpdir()
    const valid = await extensionPackage(tmp.path, {
      id: "test.settings",
      activation: ["onStartup"],
      fileViewers: null,
      settings: {
        wolframscriptPath: { type: "string", title: "Path", default: "" },
        exposeTool: { type: "string", title: "Expose", enum: ["always", "never"], default: "always" },
        level: { type: "number", title: "Level", default: 1 },
        debug: { type: "boolean", title: "Debug" },
      },
    })
    const manifest = await load(valid)
    expect(manifest.contributes.settings?.exposeTool.default).toBe("always")

    const defaultMismatch = await extensionPackage(tmp.path, {
      id: "test.settings-default",
      activation: ["onStartup"],
      fileViewers: null,
      settings: { broken: { type: "string", title: "Broken", default: 3 } },
    })
    await expect(load(defaultMismatch)).rejects.toThrow("default that does not match its type")

    const enumMismatch = await extensionPackage(tmp.path, {
      id: "test.settings-enum",
      activation: ["onStartup"],
      fileViewers: null,
      settings: { broken: { type: "string", title: "Broken", enum: ["a", 2] } },
    })
    await expect(load(enumMismatch)).rejects.toThrow("enum values that do not match its type")

    const booleanEnum = await extensionPackage(tmp.path, {
      id: "test.settings-boolean-enum",
      activation: ["onStartup"],
      fileViewers: null,
      settings: { broken: { type: "boolean", title: "Broken", enum: ["a"] } },
    })
    await expect(load(booleanEnum)).rejects.toThrow("must not declare enum values for boolean type")

    const defaultNotInEnum = await extensionPackage(tmp.path, {
      id: "test.settings-default-enum",
      activation: ["onStartup"],
      fileViewers: null,
      settings: { broken: { type: "string", title: "Broken", enum: ["a", "b"], default: "c" } },
    })
    await expect(load(defaultNotInEnum)).rejects.toThrow("not one of its enum values")
  })

  test("validates tool, command and panel activations and uniqueness", async () => {
    await using tmp = await tmpdir()
    const valid = await extensionPackage(tmp.path, {
      id: "test.contributions",
      activation: ["onTool:wolfram_eval", "onCommand:restart", "onPanel:notes"],
      fileViewers: null,
      toolRenderers: [{ tool: "wolfram_eval" }],
      commands: [{ id: "restart", title: "Restart" }],
      panels: [{ id: "notes", title: "Notes" }],
    })
    const manifest = await load(valid)
    expect(manifest.activation).toEqual(["onTool:wolfram_eval", "onCommand:restart", "onPanel:notes"])

    const unknownTool = await extensionPackage(tmp.path, {
      id: "test.unknown-tool",
      activation: ["onTool:missing"],
      fileViewers: null,
      toolRenderers: [{ tool: "wolfram_eval" }],
    })
    await expect(load(unknownTool)).rejects.toThrow("unknown tool")

    const unknownCommand = await extensionPackage(tmp.path, {
      id: "test.unknown-command",
      activation: ["onCommand:missing"],
      fileViewers: null,
      commands: [{ id: "restart", title: "Restart" }],
    })
    await expect(load(unknownCommand)).rejects.toThrow("unknown command")

    const unknownPanel = await extensionPackage(tmp.path, {
      id: "test.unknown-panel",
      activation: ["onPanel:missing"],
      fileViewers: null,
      panels: [{ id: "notes", title: "Notes" }],
    })
    await expect(load(unknownPanel)).rejects.toThrow("unknown panel")

    const completion = await extensionPackage(tmp.path, {
      id: "test.completion",
      activation: ["onCompletion:latex"],
      fileViewers: null,
      completions: [{ id: "latex", title: "LaTeX" }],
    })
    const completionManifest = await load(completion)
    expect(completionManifest.contributes.completions).toEqual([{ id: "latex", title: "LaTeX" }])

    const unknownCompletion = await extensionPackage(tmp.path, {
      id: "test.unknown-completion",
      activation: ["onCompletion:missing"],
      fileViewers: null,
      completions: [{ id: "latex", title: "LaTeX" }],
    })
    await expect(load(unknownCompletion)).rejects.toThrow("unknown completion")

    const duplicateCommand = await extensionPackage(tmp.path, {
      id: "test.duplicate-command",
      activation: ["onStartup"],
      fileViewers: null,
      commands: [
        { id: "restart", title: "A" },
        { id: "restart", title: "B" },
      ],
    })
    await expect(load(duplicateCommand)).rejects.toThrow("duplicate command id")

    const duplicateRenderer = await extensionPackage(tmp.path, {
      id: "test.duplicate-renderer",
      activation: ["onStartup"],
      fileViewers: null,
      toolRenderers: [{ tool: "wolfram_eval" }, { tool: "wolfram_eval" }],
    })
    await expect(load(duplicateRenderer)).rejects.toThrow("duplicate tool renderer")
  })

  test("logs info (not an error) for contributions without activation events", async () => {
    await using tmp = await tmpdir()
    const info = spyOn(Log.create({ service: "extension" }), "info")
    const hints = () =>
      info.mock.calls.filter(([message]) => message === "extension contribution has no matching activation event")
    try {
      // No onStartup and no matching event: the viewer still activates
      // implicitly on use, so validation logs an informational hint only.
      const hinted = await extensionPackage(tmp.path, {
        id: "test.no-activation",
        activation: [],
      })
      const manifest = await load(hinted)
      expect(manifest.contributes.fileViewers?.[0].id).toBe("hello")
      expect(hints()).toEqual([
        [
          "extension contribution has no matching activation event",
          { extension: "test.no-activation", event: "onFileViewer:hello" },
        ],
      ])

      // onStartup covers every contribution: no hint.
      info.mockClear()
      const startup = await extensionPackage(tmp.path, {
        id: "test.startup-covers",
        activation: ["onStartup"],
      })
      await load(startup)
      expect(hints()).toEqual([])

      // A declared matching event suppresses the hint for that contribution.
      info.mockClear()
      const matched = await extensionPackage(tmp.path, {
        id: "test.matched-event",
        activation: ["onFileViewer:hello", "onTool:wolfram_eval"],
        toolRenderers: [{ tool: "wolfram_eval" }],
      })
      await load(matched)
      expect(hints()).toEqual([])
    } finally {
      info.mockRestore()
    }
  })
})
