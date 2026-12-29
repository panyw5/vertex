import { defineRpc } from "@opencode-ai/extension-kit/rpc"

export const extensionID = "opencode.formula-extractor"
export const actionID = "extract-formulas"
export const panelID = "formulas"
export const maxTextLength = 256 * 1024

export type Formula = { kind: "inline" | "display"; latex: string }
export type Extraction = { formulas: Formula[]; truncated: boolean }
export type Result = Extraction & { id: string }
export type Scope = { sessionID: string; turnID: string }
export type Lookup = Scope & { resultID?: string }

export const rpc = defineRpc<{
  extractFormulas: { input: Scope & { text: string }; output: { id: string } }
  getFormulas: { input: Lookup; output: Result | null }
}>()
