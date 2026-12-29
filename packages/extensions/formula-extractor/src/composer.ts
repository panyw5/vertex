import type { Composer, ExtensionContext } from "@opencode-ai/extension-kit/web"
import { createSignal, onCleanup } from "solid-js"
import type { Formula } from "./contract"

export const composerActionID = "insert-formula-template"

export function formulaText(formula: Formula) {
  // Explicit inline delimiters also work for numeric formulas that look like currency.
  return formula.kind === "inline" ? `\\(${formula.latex}\\)` : `\n\n\\[\n${formula.latex}\n\\]\n\n`
}

export function registerComposerAction(context: Pick<ExtensionContext, "composerActions">) {
  const pending = new WeakSet<AbortSignal>()
  let disposed = false
  const registration = context.composerActions?.register({
    id: composerActionID,
    async run({ composer, signal }) {
      if (disposed || pending.has(signal)) return
      signal.throwIfAborted()
      pending.add(signal)
      try {
        await composer.insertText(formulaText({ kind: "display", latex: String.raw`\frac{a}{b}` }))
      } catch (cause) {
        signal.throwIfAborted()
        if (cause instanceof Error && cause.name !== "Error") throw cause
        throw new Error("无法插入公式模板，请确认输入框可编辑后重试。", { cause })
      } finally {
        pending.delete(signal)
      }
    },
  })
  if (!registration) return undefined
  return {
    dispose() {
      if (disposed) return
      disposed = true
      registration.dispose()
    },
  }
}

export function createDraftInsertion(getComposer: () => Composer | undefined) {
  const [state, setState] = createSignal<{ formula: Formula; status: "pending" | "inserted" | "error" }>()
  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  return {
    available: () => !!getComposer(),
    pending: () => state()?.status === "pending",
    status: (formula: Formula) => {
      const current = state()
      return current?.formula === formula ? current.status : undefined
    },
    async insert(formula: Formula) {
      if (disposed || state()?.status === "pending") return
      const composer = getComposer()
      if (!composer) return
      setState({ formula, status: "pending" })
      try {
        await composer.insertText(formulaText(formula))
        if (!disposed) setState({ formula, status: "inserted" })
      } catch {
        if (!disposed) setState({ formula, status: "error" })
      }
    },
  }
}
