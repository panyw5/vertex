import { randomUUID } from "node:crypto"
import { ExtensionRpcError } from "@opencode-ai/extension-kit/rpc"
import { defineServerExtension } from "@opencode-ai/extension-kit/server"
import { extensionID, maxTextLength, rpc, type Lookup, type Result, type Scope } from "./contract"
import { extractFormulas } from "./extract"

export const maxCachedTurns = 64

function invalid(): never {
  throw new ExtensionRpcError("invalid_input", "无效的公式摘录请求。")
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && value.trim().length > 0
}

function scopeOf(input: unknown): Scope {
  if (!input || typeof input !== "object" || !("sessionID" in input) || !("turnID" in input)) invalid()
  const { sessionID, turnID } = input
  if (!identifier(sessionID) || !identifier(turnID)) invalid()
  return { sessionID, turnID }
}

function key(directory: string | undefined, { sessionID, turnID }: Scope) {
  if (!directory?.trim() || directory.length > 32768) invalid()
  return JSON.stringify([directory, sessionID, turnID])
}

export function createService() {
  const results = new Map<string, Result>()
  let disposed = false

  function assertActive(signal: AbortSignal) {
    signal.throwIfAborted()
    if (disposed) throw new ExtensionRpcError("unavailable", "公式摘录扩展已停用。")
  }

  return {
    rpc: rpc.handlers({
      extractFormulas(input, { directory, signal }) {
        assertActive(signal)
        const scope = key(directory, scopeOf(input))
        const { text } = input
        if (typeof text !== "string") invalid()
        if (text.length > maxTextLength) throw new ExtensionRpcError("answer_too_long", "回答过长，无法提取公式。")
        const result = { id: randomUUID(), ...extractFormulas(text) }
        assertActive(signal)
        results.delete(scope)
        results.set(scope, result)
        if (results.size > maxCachedTurns) {
          const oldest = results.keys().next()
          if (!oldest.done) results.delete(oldest.value)
        }
        return { id: result.id }
      },
      getFormulas(input: Lookup, { directory, signal }) {
        assertActive(signal)
        const scope = key(directory, scopeOf(input))
        const { resultID } = input
        if (resultID !== undefined && !identifier(resultID)) invalid()
        const result = results.get(scope)
        if (!result || (resultID !== undefined && resultID !== result.id)) return null
        results.delete(scope)
        results.set(scope, result)
        return result
      },
    }),
    async dispose(this: void) {
      disposed = true
      results.clear()
    },
  }
}

export default defineServerExtension({ id: extensionID, activate: async () => createService() })
