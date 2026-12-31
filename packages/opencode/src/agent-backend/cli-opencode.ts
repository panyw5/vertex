import path from "node:path"
import type { CommandInput, ParserState } from "./cli-protocol"

type Event = Record<string, unknown>

const sessionIdPattern = /^ses_[A-Za-z0-9_-]{8,120}$/

function record(value: unknown): Event | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Event) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function errorMessage(value: unknown): string | undefined {
  return text(value) ?? text(record(value)?.message)
}

function validID(id: string): boolean {
  return id === id.trim() && sessionIdPattern.test(id)
}

export const opencode = {
  /** Non-interactive `opencode run --format json` emitting JSONL events. */
  command({ cwd, prompt, sessionID, model, mode = "restricted", stdin }: CommandInput): string[] {
    if (!["restricted", "workspace-write", "vendor-default", "full-access"].includes(mode))
      throw new Error("Unsupported OpenCode permission mode")
    if (!path.isAbsolute(cwd) || cwd.includes("\0")) throw new Error("CLI cwd must be an absolute path")
    if (!prompt.trim() || prompt.includes("\0")) throw new Error("Invalid CLI prompt")
    if (sessionID !== undefined && !validID(sessionID)) throw new Error("Invalid OpenCode CLI session ID")
    if (model !== undefined && (model !== model.trim() || !/^[\w][\w./:@+-]{0,199}$/.test(model)))
      throw new Error("Invalid CLI model")

    const args = ["opencode", "run", "--format", "json", "--standalone"]
    if (mode === "restricted") args.push("--agent", "plan")
    if (mode === "workspace-write") args.push("--agent", "build", "--auto")
    if (mode === "full-access") args.push("--agent", "build", "--auto")
    if (sessionID) args.push("--session", sessionID)
    if (model) args.push("--model", model)
    if (!stdin) args.push("--", prompt)
    return args
  },

  parse(state: ParserState): (event: Event) => void {
    let textIndex = 0
    return (event) => {
      if (state.failure) return
      const sessionId = event.sessionID ?? event.session_id
      if (sessionId !== undefined && sessionId !== null) {
        state.identify(sessionId)
        if (state.failure) return
      }

      switch (event.type) {
        case "error": {
          const message = errorMessage(event.error) ?? errorMessage(event.message) ?? "OpenCode CLI run failed"
          return state.fail(message)
        }
        case "text": {
          const part = record(event.part)
          const content = text(part?.text) ?? text(event.text)
          if (content === undefined) return
          const key = text(part?.id) ?? text(part?.partID) ?? `text:${++textIndex}`
          state.parts.set(key, content)
          return
        }
        case "step_finish": {
          const part = record(event.part)
          const reason = text(part?.reason)
          if (reason === "tool-calls") return
          if (reason === "error" || reason === "cancelled" || reason === "aborted") {
            return state.fail(`OpenCode turn ended: ${reason}`)
          }
          return state.succeed()
        }
      }
    }
  },

  validID,
}
