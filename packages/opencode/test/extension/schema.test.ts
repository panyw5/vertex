import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import {
  AnswerActionContribution,
  CodeFenceContribution,
  CompletionContribution,
  ComposerActionContribution,
  FileViewerContribution,
  Manifest,
  PERMISSIONS,
} from "../../src/extension/schema"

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
