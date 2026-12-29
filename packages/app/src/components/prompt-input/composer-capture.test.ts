import { afterEach, expect, test } from "bun:test"
import type { Prompt } from "@/context/prompt"
import { createComposerCapture, replaceComposerRange, spliceComposerText } from "./composer-capture"
import { createTextFragment, normalizeBreakAnchors, serialize } from "./editor-dom"
import { createInputUndoEntry, createInputUndoState, recordInputUndo, stepInputUndo } from "./input-undo"

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  document.getSelection()?.removeAllRanges()
})

function fixture(text: string) {
  const editor = document.createElement("div")
  editor.contentEditable = "true"
  editor.append(createTextFragment(text))
  normalizeBreakAnchors(editor)
  const panel = document.createElement("button")
  panel.textContent = "panel"
  document.body.append(editor, panel)
  let version = {}
  let enabled = true
  const capture = createComposerCapture(editor, {
    version: () => version,
    available: () => enabled,
    validate: () => undefined,
    insert: ({ range }, text) => replaceComposerRange(editor, range, text),
  })
  cleanups.push(() => {
    capture.dispose()
    editor.remove()
    panel.remove()
  })
  return {
    editor,
    panel,
    ...capture,
    changeVersion: () => (version = {}),
    disable: () => (enabled = false),
  }
}

function select(start: Node, from: number, end = start, to = from, notify = true) {
  const range = document.createRange()
  range.setStart(start, from)
  range.setEnd(end, to)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  if (notify) document.dispatchEvent(new Event("selectionchange"))
}

test("retains a multiline selection when focus and selection move to a panel", () => {
  const { editor, panel, capture } = fixture("before one\ntwo after")
  editor.focus()
  // Deliberately omit selectionchange: blur should still read the current range.
  select(editor.firstChild!, 7, editor.lastChild!, 3, false)
  panel.focus()
  select(panel.firstChild!, 0, panel.firstChild!, 5)
  const write = capture()
  write("<b>x</b>\ny")
  expect(serialize(editor)).toBe("before <b>x</b>\ny after")
  expect(editor.querySelector("b")).toBeNull()
  expect(document.activeElement).toBe(panel)
  expect(write).toThrow(expect.objectContaining({ name: "ComposerUnavailableError" }))
})

test("a fresh action after draft reset ignores a stale blurred selection but revokes pending writes", () => {
  const { editor, panel, capture, changeVersion } = fixture("old")
  editor.focus()
  select(editor.firstChild!, 0, editor.firstChild!, 3)
  panel.focus()
  const stale = capture()
  editor.textContent = "new"
  changeVersion()
  expect(() => stale("lost")).toThrow(expect.objectContaining({ name: "DraftChangedError" }))
  capture()("!")
  expect(serialize(editor)).toBe("new!")
})

test("rejects a changed editor selection but ignores unrelated panel selections", () => {
  const { editor, capture } = fixture("abcdef")
  editor.focus()
  select(editor.firstChild!, 1, editor.firstChild!, 3)
  const write = capture()
  select(editor.firstChild!, 2, editor.firstChild!, 3)
  expect(() => write("x")).toThrow(expect.objectContaining({ name: "DraftChangedError" }))
  expect(serialize(editor)).toBe("abcdef")
})

test("rejects a selection that crosses the editor boundary", () => {
  const { editor, panel, capture } = fixture("abc")
  editor.focus()
  select(editor.firstChild!, 1, panel.firstChild!, 3)
  expect(capture).toThrow(expect.objectContaining({ name: "DraftChangedError" }))
})

test("rejects model version changes and synchronous DOM edits even if reverted", () => {
  const { editor, capture, changeVersion } = fixture("abc")
  editor.focus()
  select(editor.firstChild!, 1)
  const oldVersion = capture()
  changeVersion()
  expect(() => oldVersion("x")).toThrow(expect.objectContaining({ name: "DraftChangedError" }))
  const oldDom = capture()
  editor.firstChild!.textContent = "new"
  editor.firstChild!.textContent = "abc"
  expect(() => oldDom("x")).toThrow(expect.objectContaining({ name: "DraftChangedError" }))
  expect(serialize(editor)).toBe("abc")
})

test("rejects an unavailable editor at capture and write; disposed snapshots stay invalid", () => {
  const one = fixture("abc")
  const write = one.capture()
  one.disable()
  expect(one.capture).toThrow(expect.objectContaining({ name: "ComposerUnavailableError" }))
  expect(() => write("x")).toThrow(expect.objectContaining({ name: "ComposerUnavailableError" }))
  const two = fixture("abc")
  const later = two.capture()
  two.dispose()
  expect(() => later("x")).toThrow(expect.objectContaining({ name: "ComposerUnavailableError" }))
})

test("appends at an untouched draft's end and preserves only the requested line breaks", () => {
  const { editor, capture } = fixture("line\n")
  capture()("\nnext\n")
  expect(serialize(editor)).toBe("line\n\nnext\n")
  capture()("tail")
  expect(serialize(editor)).toBe("line\n\nnext\ntail")
})

test("preserves the DOM pill node and keeps reference metadata and attachments in undo and redo", () => {
  const { editor, capture } = fixture("left\nright")
  const pill = document.createElement("span")
  pill.dataset.type = "file"
  pill.dataset.content = "@src/file.ts"
  pill.contentEditable = "false"
  pill.textContent = "@file.ts"
  editor.append(pill)
  editor.focus()
  select(editor.firstChild!, 2, editor.lastChild!.previousSibling!, 2)
  capture()("X\nY")
  expect(serialize(editor)).toBe("leX\nYght@src/file.ts")
  expect(editor.lastChild).toBe(pill)

  const file = {
    type: "file" as const,
    content: "@src/file.ts",
    path: "src/file.ts",
    selection: { startLine: 2, startChar: 0, endLine: 4, endChar: 0 },
    start: 10,
    end: 22,
  }
  const image = {
    type: "image" as const,
    id: "image",
    filename: "image.png",
    mime: "image/png",
    dataUrl: "data:image/png;base64,abc",
  }
  const prev: Prompt = [{ type: "text", content: "left\nright", start: 0, end: 10 }, file, image]
  expect(() => spliceComposerText(prev, 2, 11, "bad")).toThrow(expect.objectContaining({ name: "DraftChangedError" }))
  const next = spliceComposerText(prev, 2, 7, "X\nY")
  expect(next).toEqual([
    { type: "text", content: "leX\nYght", start: 0, end: 8 },
    { ...file, start: 8, end: 20 },
    image,
  ])
  const state = recordInputUndo({
    state: createInputUndoState(createInputUndoEntry(prev.slice(0, 2))),
    prev: createInputUndoEntry(prev, 2),
    next: createInputUndoEntry(next, 5),
    time: 1010,
    last: 1000,
    isolated: true,
  })
  const undo = stepInputUndo(state, "undo")!
  expect(undo.entry).toEqual({ prompt: prev, cursor: 2 })
  expect(stepInputUndo(undo.state, "redo")?.entry).toEqual({ prompt: next, cursor: 5 })
})
