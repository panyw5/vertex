import { expect, test } from "bun:test"
import { extractFormulas, maxFormulaLength, maxFormulas } from "../src/extract"

const inline = (latex: string) => ({ kind: "inline" as const, latex })
const display = (latex: string) => ({ kind: "display" as const, latex })

test("preserves all four delimiter styles in answer order, including repeated formulas", () => {
  const text = [
    "从 $x_1$ 开始。",
    String.raw`再用 \(\alpha\)。`,
    "$$",
    "x=1",
    "",
    "y=2",
    "$$",
    "",
    String.raw`\[\frac{a}{b}\]`,
    "最后 $x_1$。",
  ].join("\n")
  expect(extractFormulas(text)).toEqual({
    formulas: [inline("x_1"), inline("\\alpha"), display("x=1\n\ny=2"), display("\\frac{a}{b}"), inline("x_1")],
    truncated: false,
  })
})

test("works inside Markdown containers and surrounding Chinese punctuation", () => {
  const text = [
    "**公式 $a$**，以及 ($b$)。",
    "",
    "> $$",
    "> c^2",
    "> $$",
    "",
    "- $d$",
    "- $e$",
    "",
    "| $f$ | g |",
    "| --- | --- |",
    "| h | $i$ |",
  ].join("\r\n")
  expect(extractFormulas(text).formulas).toEqual([
    inline("a"),
    inline("b"),
    display("c^2"),
    inline("d"),
    inline("e"),
    inline("f"),
    inline("i"),
  ])
})

test("skips inline, nested, indented, fenced and HTML code, including an unclosed fence", () => {
  const text = [
    '跳过 `$x$`、`` `$y$` ``、<code class="lang">$z$</code>，保留 $a$。',
    "",
    "    $indented$",
    "",
    "```txt",
    "$$fenced$$",
    "```",
    "",
    "- ~~~js",
    "  $nested$",
    "  ~~~",
    "",
    "<pre>$html$</pre>",
    "",
    "$$b$$",
    "",
    "~~~~",
    "$unclosed$",
  ].join("\n")
  expect(extractFormulas(text).formulas).toEqual([inline("a"), display("b")])
})

test("ignores typical amounts but keeps adjacent math and numeric-led expressions", () => {
  const text = [
    "$5 and $10；$12.50、$1,200.00 USD，接下来 $x$。",
    "",
    "$2.50-$5.00；报价是 $30 and the slope is $m$.",
    "",
    "$5$ / $5 USD$ / $5元$；但 $5x$、$2+2$、$-2.5y$ 和 $$5$$ 是公式。",
  ].join("\n")
  expect(extractFormulas(text).formulas).toEqual([
    inline("x"),
    inline("m"),
    inline("5x"),
    inline("2+2"),
    inline("-2.5y"),
    display("5"),
  ])
})

test("ignores escaped or unmatched delimiters and preserves escaped dollars within math", () => {
  const text = [
    String.raw`\$cash and \\(not math\\) and \\[not math\\]`,
    "$$$bad$$$",
    "",
    "$$",
    "```",
    "$ignored$",
    "```",
    "",
    String.raw`good: $\text{\$5}$ and \(x_{1}\).`,
    "",
    "$unclosed",
  ].join("\n")
  expect(extractFormulas(text).formulas).toEqual([inline("\\text{\\$5}"), inline("x_{1}")])
})

test("returns a genuine empty result and caps oversized output", () => {
  expect(extractFormulas("没有公式：`$x$`，价格 $5。")).toEqual({ formulas: [], truncated: false })
  const oversized = `$$${"x".repeat(maxFormulaLength + 1)}$$\n\n`
  const excess = Array.from({ length: maxFormulas + 1 }, (_, index) => `$x_${index}$`).join(" ")
  const result = extractFormulas(oversized + excess)
  expect(result.truncated).toBe(true)
  expect(result.formulas).toHaveLength(maxFormulas)
  expect(result.formulas.at(-1)).toEqual(inline(`x_${maxFormulas - 1}`))
})
