import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import {
  AnswerActionContribution,
  CodeFenceContribution,
  CompletionContribution,
  ComposerActionContribution,
  FileViewerContribution,
  Manifest,
  MenuContribution,
  PERMISSIONS,
  StatusItemContribution,
} from "../../src/extension/schema"
import { ConfigParse } from "../../src/config/parse"

const viewer = { id: "hello", title: "Hello", extensions: ["hello"] }

describe("extension file viewer content schema", () => {
  test("preserves legacy and explicit text/self ownership", () => {
    const decode = Schema.decodeUnknownSync(FileViewerContribution)
    expect(decode(viewer).content).toBeUndefined()
    for (const content of ["text", "self"] as const) {
      expect(decode({ ...viewer, content }).content).toBe(content)
    }
  })

  test("rejects unsupported content ownership", () => {
    const decode = Schema.decodeUnknownSync(FileViewerContribution)
    for (const content of ["binary", "", true, null]) {
      expect(() => decode({ ...viewer, content })).toThrow()
    }
  })

  test("retains content in the complete extension manifest", () => {
    const manifest = Schema.decodeUnknownSync(Manifest)({
      manifestVersion: 1,
      id: "test.viewer",
      displayName: "Viewer",
      contributes: { fileViewers: [{ ...viewer, mode: "replace", content: "self" }] },
    })
    expect(manifest.contributes?.fileViewers?.[0].content).toBe("self")
  })
})

describe("extension action schemas", () => {
  const action = { id: "extract-formulas", title: "提取公式" }
  const decode = Schema.decodeUnknownSync(AnswerActionContribution)

  test("rejects malformed answer and composer action declarations", () => {
    const decodeComposer = Schema.decodeUnknownSync(ComposerActionContribution)
    for (const invalid of [
      { title: action.title },
      { ...action, id: "" },
      { ...action, id: "Extract/formulas" },
      { id: action.id },
      { ...action, title: "" },
      { ...action, title: " \t\n" },
      { ...action, icon: 1 },
    ]) {
      expect(() => decode(invalid)).toThrow()
      expect(() => decodeComposer(invalid)).toThrow()
    }
  })

  test("does not expand the activation vocabulary", () => {
    expect(() =>
      Schema.decodeUnknownSync(Manifest)({
        manifestVersion: 1,
        id: "test.formulas",
        displayName: "Formulas",
        activation: ["onAnswerAction:extract-formulas"],
        contributes: { answerActions: [action] },
      }),
    ).toThrow()
  })
})

describe("extension contribution coexistence", () => {
  test("one manifest keeps answer actions, composer actions, code fences and completions together", () => {
    const contributes = {
      answerActions: [{ id: "formula", title: "提取公式", icon: "sigma" }],
      composerActions: [{ id: "formula", title: "插入公式" }],
      codeFences: [{ id: "formula", title: "公式预览", languages: ["latex", "tex"] }],
      completions: [{ id: "formula", title: "LaTeX" }],
    }
    const manifest = Schema.decodeUnknownSync(Manifest)({
      manifestVersion: 1,
      id: "test.formulas",
      displayName: "Formulas",
      activation: ["onCompletion:formula"],
      contributes,
    })
    expect(manifest.activation).toEqual(["onCompletion:formula"])
    expect(manifest.contributes).toEqual(contributes)
    expect(Schema.decodeUnknownSync(CompletionContribution)(contributes.completions[0])).toEqual(
      contributes.completions[0],
    )
  })
})

describe("extension status item schema", () => {
  const decode = Schema.decodeUnknownSync(StatusItemContribution)
  const decodeManifest = (contributes: unknown) =>
    Schema.decodeUnknownSync(Manifest)({ manifestVersion: 1, id: "test.status", displayName: "Status", contributes })

  test("retains status items in the complete extension manifest", () => {
    const statusItems = [
      { id: "kernels", title: "WolframScript 内核", icon: "terminal", command: "show-kernels" },
      { id: "idle", title: "空闲" },
    ]
    expect(decodeManifest({ statusItems }).contributes?.statusItems).toEqual(statusItems)
  })

  test("rejects malformed status items and caps them at 4 entries", () => {
    for (const invalid of [
      { id: "kernels", title: " " },
      { id: "kernels" },
      { id: "Kernels/1", title: "K" },
      { id: "kernels", title: "K", command: "Bad/Command" },
    ]) {
      expect(() => decode(invalid)).toThrow()
    }
    const statusItems = Array.from({ length: 5 }, (_, index) => ({ id: `s${index}`, title: "S" }))
    expect(decodeManifest({ statusItems: statusItems.slice(0, 4) }).contributes?.statusItems).toHaveLength(4)
    expect(() => decodeManifest({ statusItems })).toThrow()
  })
})

describe("extension menu schema", () => {
  const menu = { id: "copy-relative", title: "复制相对路径", icon: "copy", targets: ["file"] }
  const decode = Schema.decodeUnknownSync(MenuContribution)
  const decodeManifest = (contributes: unknown) =>
    Schema.decodeUnknownSync(Manifest)({ manifestVersion: 1, id: "test.menus", displayName: "Menus", contributes })

  test("retains menus in the complete extension manifest", () => {
    const menus = [menu, { id: "pin", title: "固定会话", targets: ["session", "file"] }]
    expect(decodeManifest({ menus }).contributes?.menus).toEqual(menus)
  })

  test("accepts unknown target strings so newer targets do not reject the manifest", () => {
    expect(decode({ ...menu, targets: ["file", "terminal"] }).targets).toEqual(["file", "terminal"])
  })

  test("rejects malformed menu declarations", () => {
    for (const invalid of [
      { ...menu, targets: [] },
      { ...menu, targets: ["file", "session", "a", "b", "c"] },
      { ...menu, targets: "file" },
      { ...menu, targets: [1] },
      { id: menu.id, title: menu.title },
      { ...menu, title: " " },
      { ...menu, id: "Copy/Relative" },
    ]) {
      expect(() => decode(invalid)).toThrow()
    }
  })

  test("caps menus at 16 entries per extension", () => {
    const menus = Array.from({ length: 17 }, (_, index) => ({ ...menu, id: `menu-${index}` }))
    expect(decodeManifest({ menus: menus.slice(0, 16) }).contributes?.menus).toHaveLength(16)
    expect(() => decodeManifest({ menus })).toThrow()
  })

  test("manifest parsing drops unknown contributes keys instead of rejecting", () => {
    // ConfigParse only rejects unknown top-level keys; nested structs strip
    // excess properties. This is what a host without `menus` support does.
    const manifest = ConfigParse.schema(
      Manifest,
      {
        manifestVersion: 1,
        id: "test.future",
        displayName: "Future",
        contributes: { futureKind: [{ id: "x" }], panels: [{ id: "p", title: "P" }] },
      },
      "package.json",
    )
    expect(manifest.contributes).toEqual({ panels: [{ id: "p", title: "P" }] })
    expect(() =>
      ConfigParse.schema(Manifest, { manifestVersion: 1, id: "test.future", displayName: "F", extra: 1 }, "x"),
    ).toThrow()
  })
})

describe("extension code fence schema", () => {
  const fence = { id: "chart.preview", title: "图表预览", languages: ["chart"] }
  const decode = Schema.decodeUnknownSync(CodeFenceContribution)

  test("retains valid code fences in a manifest", () => {
    const languages = ["c++", "c#", "1.a_b-c", "a".repeat(32), ...Array.from({ length: 12 }, (_, i) => `lang${i}`)]
    const codeFences = [fence, { ...fence, id: "more", languages }]
    const manifest = Schema.decodeUnknownSync(Manifest)({
      manifestVersion: 1,
      id: "test.chart",
      displayName: "Chart",
      contributes: { codeFences },
    })
    expect(manifest.contributes?.codeFences).toEqual(codeFences)
  })

  test.each(["Chart", "", "-chart", "chart/line", "a".repeat(33)])("rejects invalid language %j", (language) => {
    expect(() => decode({ ...fence, languages: [language] })).toThrow()
  })

  test("rejects language lists outside 1 to 16 items", () => {
    expect(() => decode({ ...fence, languages: [] })).toThrow()
    expect(() => decode({ ...fence, languages: Array.from({ length: 17 }, (_, i) => `lang${i}`) })).toThrow()
  })

  test("rejects invalid contribution IDs and blank titles", () => {
    expect(() => decode({ ...fence, id: "Chart/preview" })).toThrow()
    expect(() => decode({ ...fence, title: " \t\n" })).toThrow()
  })
})

describe("extension permission vocabulary", () => {
  test("covers every permission declared by the bundled extensions", () => {
    expect(PERMISSIONS).toEqual(["fs:read", "fs:write", "process:spawn", "network", "tools", "settings:secret"])
  })

  test("accepts unknown permission strings for forward compatibility", () => {
    const manifest = Schema.decodeUnknownSync(Manifest)({
      manifestVersion: 1,
      id: "test.permissions",
      displayName: "Permissions",
      permissions: [...PERMISSIONS, "unknown:thing"],
    })
    expect(manifest.permissions).toContain("unknown:thing")
  })
})
