import katex from "katex"
import type { Formula } from "./contract"

export function renderFormula(formula: Formula): string | undefined {
  try {
    return katex.renderToString(formula.latex, {
      displayMode: formula.kind === "display",
      output: "htmlAndMathml",
      trust: false,
      strict: "ignore",
      throwOnError: true,
      maxExpand: 200,
      maxSize: 12,
    })
  } catch {
    return undefined
  }
}
