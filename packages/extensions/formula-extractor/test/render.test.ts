import { expect, test } from "bun:test"
import { renderFormula } from "../src/render"

test("renders accessible MathML and distinguishes block math", () => {
  expect(renderFormula({ kind: "display", latex: String.raw`\frac{1}{2}` })).toContain(
    '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">',
  )
  expect(renderFormula({ kind: "inline", latex: "x^2" })).not.toContain("katex-display")
})

test("blocks trusted HTML and falls back cleanly for malformed math", () => {
  expect(renderFormula({ kind: "inline", latex: String.raw`\href{javascript:alert(1)}{x}` })).not.toContain("<a ")
  expect(renderFormula({ kind: "inline", latex: String.raw`\htmlClass{injected}{x}` })).not.toContain(
    'class="injected"',
  )
  expect(renderFormula({ kind: "inline", latex: String.raw`\frac{` })).toBeUndefined()
})
