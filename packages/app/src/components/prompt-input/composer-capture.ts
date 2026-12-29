import type { Prompt } from "@/context/prompt"
import { createTextFragment, getNodeLength, isBreakAnchorNode, isBreakNode, normalizeBreakAnchors } from "./editor-dom"

export const composerUnavailable = (message: string) => new DOMException(message, "ComposerUnavailableError")
export const draftChanged = (message: string) => new DOMException(message, "DraftChangedError")

function offsetOf(editor: HTMLElement, node: Node, offset: number) {
  if (node !== editor && (node.parentNode !== editor || node.nodeType !== Node.TEXT_NODE)) return
  const children = Array.from(editor.childNodes)
  const index = node === editor ? offset : children.indexOf(node as ChildNode)
  const prefix = children.slice(0, index).reduce((length, child) => length + getNodeLength(child), 0)
  return prefix + (node === editor ? 0 : (node.textContent ?? "").slice(0, offset).replace(/\u200B/g, "").length)
}

function bookmark(editor: HTMLElement, range: Range) {
  const start = offsetOf(editor, range.startContainer, range.startOffset)
  const end = offsetOf(editor, range.endContainer, range.endOffset)
  if (start === undefined || end === undefined) return
  return { range: range.cloneRange(), start, end }
}

type Bookmark = NonNullable<ReturnType<typeof bookmark>>

export function createComposerCapture(
  editor: HTMLElement,
  input: {
    available: () => boolean
    version: () => object
    validate: (start: number, end: number) => void
    insert: (selection: Bookmark, text: string) => Range | undefined
  },
) {
  const doc = editor.ownerDocument
  let active = true
  let revision = 0
  let saved: { selection: Bookmark | undefined; version: object; revision: number } | undefined
  const observer = new MutationObserver(() => revision++)
  observer.observe(editor, { subtree: true, childList: true, characterData: true })

  const version = () => {
    if (observer.takeRecords().length) revision++
    return { version: input.version(), revision }
  }
  const remember = (range: Range | undefined) => {
    saved = { selection: range && bookmark(editor, range), ...version() }
  }
  const recordSelection = (blur = false) => {
    if (!blur && doc.activeElement !== editor) return
    if (!input.available()) return
    const selection = doc.getSelection()
    const range = selection?.rangeCount === 1 ? selection.getRangeAt(0) : undefined
    if (range && editor.contains(range.startContainer) && editor.contains(range.endContainer)) {
      remember(range)
      return
    }
    // Moving focus or selecting text in a panel must not erase the editor bookmark.
    if (!blur && selection?.rangeCount) remember(undefined)
  }
  const onSelectionChange = () => recordSelection()
  const onBlur = () => recordSelection(true)
  doc.addEventListener("selectionchange", onSelectionChange)
  editor.addEventListener("blur", onBlur)

  const available = () => {
    if (!active || !editor.isConnected || !input.available())
      throw composerUnavailable("The draft editor is unavailable")
  }
  const sameVersion = (snapshot: ReturnType<typeof version>) => {
    const current = version()
    return snapshot.version === current.version && snapshot.revision === current.revision
  }

  return {
    dispose() {
      active = false
      observer.disconnect()
      doc.removeEventListener("selectionchange", onSelectionChange)
      editor.removeEventListener("blur", onBlur)
      saved = undefined
    },
    capture() {
      available()
      recordSelection()
      // A new invocation after reset or hydration must not inherit an old draft's offsets.
      // Already-issued callbacks still check their original snapshot on commit.
      if (!saved || (doc.activeElement !== editor && !sameVersion(saved))) {
        const end = doc.createRange()
        end.selectNodeContents(editor)
        end.collapse(false)
        remember(end)
      }
      const snapshot = saved
      const target = snapshot?.selection
      if (!snapshot || !target || !sameVersion(snapshot)) throw draftChanged("The draft selection is no longer valid")
      input.validate(target.start, target.end)
      let used = false
      return (text: string) => {
        if (used) throw composerUnavailable("This draft insertion has already been used")
        used = true
        available()
        if (!sameVersion(snapshot)) throw draftChanged("The draft changed after the selection was captured")
        recordSelection()
        if (saved?.selection?.start !== target.start || saved?.selection?.end !== target.end) {
          throw draftChanged("The draft selection changed after it was captured")
        }
        input.validate(target.start, target.end)
        const range = input.insert(target, text)
        if (range) remember(range)
      }
    },
  }
}

// Splice the model independently of DOM parsing, which does not retain all pill metadata.
export function spliceComposerText(prompt: Prompt, start: number, end: number, text: string): Prompt {
  const next: Prompt = []
  let source = 0
  let position = 0
  let inserted = false
  const append = (content: string) => {
    if (!content) return
    const prev = next.at(-1)
    if (prev?.type === "text") {
      prev.content += content
      prev.end += content.length
    } else next.push({ type: "text", content, start: position, end: position + content.length })
    position += content.length
  }
  const insert = () => {
    if (inserted) return
    inserted = true
    append(text)
  }
  for (const part of prompt) {
    if (part.type === "image") {
      if (start <= source) insert()
      next.push(part)
      continue
    }
    const from = source
    source += part.content.length
    if (part.type !== "text") {
      if (start < source && end > from) throw draftChanged("The selection overlaps a draft reference")
      if (start <= from) insert()
      next.push({ ...part, start: position, end: position + part.content.length })
      position += part.content.length
      continue
    }
    append(part.content.slice(0, Math.max(0, start - from)))
    if (start > source) continue
    insert()
    append(part.content.slice(Math.max(0, end - from)))
  }
  if (start < 0 || end < start || end > source) throw draftChanged("The draft selection is out of bounds")
  insert()
  if (next.some((part) => part.type !== "image")) return next
  return [{ type: "text", content: "", start: 0, end: 0 }, ...next]
}

export function replaceComposerRange(editor: HTMLElement, range: Range, text: string) {
  const fragment = createTextFragment(text)
  const last = fragment.lastChild
  range.deleteContents()
  if (last) {
    range.insertNode(fragment)
    range.setStartAfter(last)
  }
  range.collapse(true)
  // Range operations can leave empty split nodes and displace old break anchors.
  for (const node of Array.from(editor.childNodes)) {
    if (node.nodeType !== Node.TEXT_NODE) continue
    if (!node.textContent || (node.textContent === "\u200B" && !isBreakAnchorNode(node))) node.remove()
  }
  normalizeBreakAnchors(editor)
  if (isBreakNode(last) && isBreakAnchorNode(last.nextSibling)) range.setStart(last.nextSibling, 0)
  range.collapse(true)
  return range
}
