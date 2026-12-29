import { Marked, type Token, type TokenizerExtension } from "marked"
import type { Extraction, Formula } from "./contract"

export const maxFormulas = 80
export const maxFormulaLength = 4096

// Treat a dollar-only amount or an amount followed by prose as currency.
// Numeric-led expressions with operators, commands or a variable (5x) still work.
function isCurrency(latex: string) {
  if (!/^[+-]?\d/.test(latex)) return false
  if (/^[+-]?\d[\d,.]*(?:\s*(?:k|m|bn|usd|cad|aud|hkd|sgd|dollars?|美元|元))?$/i.test(latex)) return true
  if (/[\\^_{}=+*/<>−-]/.test(latex.replace(/^[+-]/, ""))) return false
  return /^[+-]?\d[\d,.]*\s+\p{L}/u.test(latex) || /^[+-]?\d[\d,.]*[^\x00-\x7f]/u.test(latex)
}

// A backslash and its next character are consumed as a pair unless they open
// a nested formula or close this one. Backticks are left to Markdown.
const dollar = /^\$((?:[^$\\`\n]|\\[^\n])+)\$(?![$\d])/
const paren = /^\\\(((?:[^\\`\n]|\\[^()\n])+)\\\)/
const doubleDollar = /^\$\$((?:[^$\\`]|\$(?!\$)|\\[\s\S])*?)\$\$(?!\$)/
const bracket = /^\\\[((?:[^\\`]|\\(?!\[|\])[\s\S])*?)\\\]/
const startDisplayLine = /^(?: {0,3})(?:\$\$(?!\$)|\\\[)/

function mathToken(raw: string, latex: string, kind: Formula["kind"]) {
  return { type: "extractedMath" as const, raw, formula: { latex: latex.trim(), kind } }
}

function isMathToken(token: Token): token is ReturnType<typeof mathToken> {
  return token.type === "extractedMath"
}

const inlineMath: TokenizerExtension = {
  name: "inlineMath",
  level: "inline",
  start(src) {
    return /\$|\\(?:\(|\[)/.exec(src)?.index
  },
  tokenizer(src) {
    if (this.lexer.state.inRawBlock) return undefined
    if (/^<code(?:\s|>)/i.test(src)) {
      const code = /^<code\b[^>]*>[\s\S]*?<\/code\s*>/i.exec(src)
      if (code) return { type: "ignoredCode", raw: code[0] }
    }
    if (src[0] === "$") {
      const run = /^\$+/.exec(src)![0]
      if (run.length === 2) {
        const match = doubleDollar.exec(src)
        if (match?.[1].trim()) return mathToken(match[0], match[1], "display")
      } else if (run.length === 1) {
        const match = dollar.exec(src)
        const latex = match?.[1]
        if (match && latex && !/^\s|\s$/.test(latex) && !isCurrency(latex)) {
          return mathToken(match[0], latex, "inline")
        }
      }
      // Consume the entire unmatched run so $$$ doesn't become a $$ opener.
      return { type: "unmatchedDollar", raw: run }
    }
    const match = src.startsWith("\\(") ? paren.exec(src) : src.startsWith("\\[") ? bracket.exec(src) : undefined
    return match?.[1].trim() ? mathToken(match[0], match[1], src[1] === "(" ? "inline" : "display") : undefined
  },
}

const displayMath: TokenizerExtension = {
  name: "displayMath",
  level: "block",
  start(src) {
    // Marked omits the first character when searching ahead for a block.
    return /\n(?= {0,3}(?:\$\$(?!\$)|\\\[))/.exec(src)?.index
  },
  tokenizer(src) {
    const opening = startDisplayLine.exec(src)
    if (!opening) return undefined
    const indent = opening[0].length - 2
    const match = (src[indent] === "$" ? doubleDollar : bracket).exec(src.slice(indent))
    if (!match?.[1].trim() || /^ {0,3}~~~+/m.test(match[1])) return undefined
    const tail = /^[ \t]*(?:\n|$)/.exec(src.slice(indent + match[0].length))
    return tail ? mathToken(src.slice(0, indent) + match[0] + tail[0], match[1], "display") : undefined
  },
}

const markdown = new Marked({ extensions: [displayMath, inlineMath] })

export function extractFormulas(text: string): Extraction {
  const formulas: Formula[] = []
  let truncated = false
  void markdown.walkTokens(markdown.lexer(text), (token) => {
    if (!isMathToken(token)) return
    const { formula } = token
    if (formulas.length >= maxFormulas || formula.latex.length > maxFormulaLength) {
      truncated = true
      return
    }
    // Copy the slice so a short formula can't keep the entire answer alive.
    formulas.push({ ...formula, latex: structuredClone(formula.latex) })
  })
  return { formulas, truncated }
}
