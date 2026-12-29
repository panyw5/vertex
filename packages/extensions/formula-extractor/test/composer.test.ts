import { expect, mock, test } from "bun:test"
import type { ComposerAction, ComposerInvocation } from "@opencode-ai/extension-kit/web"
import { createRoot } from "solid-js"
import manifest from "../package.json"
import { createDraftInsertion, formulaText, registerComposerAction } from "../src/composer"
import type { Formula } from "../src/contract"
import { extractFormulas } from "../src/extract"

const inline: Formula = { kind: "inline", latex: "42" }
const display: Formula = { kind: "display", latex: "x = 1\ny = 2" }

test("delimits both kinds without changing their LaTeX source", () => {
  expect(formulaText(inline)).toBe(String.raw`\(42\)`)
  expect(formulaText(display)).toBe("\n\n\\[\nx = 1\ny = 2\n\\]\n\n")
  expect(extractFormulas(`前${formulaText(inline)}后${formulaText(display)}正文`).formulas).toEqual([inline, display])
})

test("panel insertion is optional, single-flight and retryable", async () => {
  const write = Promise.withResolvers<void>()
  const insertText = mock((_text: string) => write.promise)
  let composer: ComposerInvocation["composer"] | undefined
  const fixture = createRoot((dispose) => ({ dispose, draft: createDraftInsertion(() => composer) }))
  const { draft } = fixture
  try {
    expect(draft.available()).toBe(false)
    await draft.insert(inline)
    expect(draft.status(inline)).toBeUndefined()
    composer = { insertText }
    expect(draft.available()).toBe(true)
    const first = draft.insert(inline)
    expect(draft.pending()).toBe(true)
    expect(draft.status(inline)).toBe("pending")
    await draft.insert(inline)
    await draft.insert(display)
    expect(insertText).toHaveBeenCalledTimes(1)
    expect(insertText).toHaveBeenCalledWith(formulaText(inline))
    write.reject(new Error("Editor unavailable"))
    await first
    expect(draft.pending()).toBe(false)
    expect(draft.status(inline)).toBe("error")
    insertText.mockResolvedValueOnce(undefined)
    await draft.insert(display)
    expect(insertText).toHaveBeenLastCalledWith(formulaText(display))
    expect(draft.status(inline)).toBeUndefined()
    expect(draft.status(display)).toBe("inserted")
  } finally {
    fixture.dispose()
  }
})

test("a closed panel ignores late completion and cannot start another write", async () => {
  const write = Promise.withResolvers<void>()
  const insertText = mock(() => write.promise)
  const { draft, dispose } = createRoot((dispose) => ({ dispose, draft: createDraftInsertion(() => ({ insertText })) }))
  const first = draft.insert(inline)
  dispose()
  write.resolve()
  await first
  expect(draft.status(inline)).toBe("pending")
  await draft.insert(display)
  expect(insertText).toHaveBeenCalledTimes(1)
})

test("menu action matches the manifest, propagates failure, and unregisters", async () => {
  expect(registerComposerAction({})).toBeUndefined()
  const dispose = mock(() => {})
  const register = mock((_: ComposerAction) => ({ dispose }))
  const registration = registerComposerAction({ composerActions: { register } })
  const [action] = register.mock.calls[0]
  expect(manifest.opencode.contributes.composerActions).toContainEqual({ id: action.id, title: "插入公式模板" })

  const write = Promise.withResolvers<void>()
  const insertText = mock((_text: string) => write.promise)
  const invocation: ComposerInvocation = {
    directory: "/paper",
    sessionID: undefined,
    signal: new AbortController().signal,
    composer: { insertText },
  }
  expect(Promise.resolve(action.run({ ...invocation, signal: AbortSignal.abort() }))).rejects.toMatchObject({
    name: "AbortError",
  })
  expect(insertText).not.toHaveBeenCalled()

  const run = Promise.resolve(action.run(invocation))
  await action.run(invocation)
  expect(insertText).toHaveBeenCalledTimes(1)
  expect(insertText).toHaveBeenCalledWith("\n\n\\[\n\\frac{a}{b}\n\\]\n\n")
  write.reject(new Error("Draft changed"))
  expect(run).rejects.toThrow("无法插入公式模板")
  insertText.mockResolvedValueOnce(undefined)
  await action.run(invocation)
  expect(insertText).toHaveBeenCalledTimes(2)

  registration?.dispose()
  registration?.dispose()
  await action.run(invocation)
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(insertText).toHaveBeenCalledTimes(2)
})
