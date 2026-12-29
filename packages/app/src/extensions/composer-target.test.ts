import { expect, test } from "bun:test"
import { createComposerTargets } from "./composer-target"

test("capture never follows a replaced, hidden or ambiguous editor", () => {
  const editors = createComposerTargets()
  const writes: string[] = []
  const target = { ready: () => true, capture: () => (text: string) => writes.push(text) }
  const release = editors.register("one", target)
  editors.register("other", target)
  const insert = editors.capture("one")
  const replacement = { ...target }
  editors.register("one", replacement)
  expect(() => editors.capture("one")).toThrow()
  release()
  expect(() => insert("stale")).toThrow()
  expect(() => editors.capture("one", target)).toThrow()
  replacement.ready = () => false
  expect(() => editors.capture("one")).toThrow()
  editors.capture("other")("ok")
  expect(writes).toEqual(["ok"])
})

test("composer validates text before editing and preserves line breaks", () => {
  const editors = createComposerTargets()
  const writes: string[] = []
  editors.register("draft", { ready: () => true, capture: () => (text) => writes.push(text) })
  for (const value of ["", "\u200B", "a\0b", "a".repeat(65537)]) expect(() => editors.capture("draft")(value)).toThrow()
  editors.capture("draft")("a\r\nb\rc")
  expect(writes).toEqual(["a\nb\nc"])
})
