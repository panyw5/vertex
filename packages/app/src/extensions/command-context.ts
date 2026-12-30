import type { CommandContext } from "./context"

export type CommandContextSource = {
  /** Must return false for keep-alive / hidden / detached session pages. */
  active(): boolean
  read(): CommandContext
}

export function freezeCommandContext(raw?: CommandContext): CommandContext {
  if (!raw) return Object.freeze({})
  const out: {
    directory?: string
    sessionID?: string
    file?: { readonly directory: string; readonly path: string }
  } = {}
  if (typeof raw.directory === "string" && raw.directory) out.directory = raw.directory
  if (typeof raw.sessionID === "string" && raw.sessionID) out.sessionID = raw.sessionID
  if (
    raw.file &&
    typeof raw.file.directory === "string" &&
    raw.file.directory &&
    typeof raw.file.path === "string" &&
    raw.file.path
  ) {
    out.file = Object.freeze({ directory: raw.file.directory, path: raw.file.path })
  }
  return Object.freeze(out)
}

// Mirrors composer-target.ts: keep-alive or hidden session pages may remain
// mounted, so only a uniquely active source may publish command focus context.
export function createCommandContextRegistry() {
  const sources = new Set<CommandContextSource>()

  function register(source: CommandContextSource) {
    sources.add(source)
    console.debug(`[extension-command-context] register count=${String(sources.size)}`)
    return () => {
      if (!sources.delete(source)) return
      console.debug(`[extension-command-context] unregister count=${String(sources.size)}`)
    }
  }

  function snapshot(): CommandContext {
    const matches = [...sources].filter((source) => source.active())
    if (matches.length !== 1) {
      console.debug(
        `[extension-command-context] snapshot empty active=${String(matches.length)} total=${String(sources.size)}`,
      )
      return Object.freeze({})
    }
    const frozen = freezeCommandContext(matches[0]!.read())
    console.debug(
      `[extension-command-context] snapshot directory=${frozen.directory ?? "none"} session=${frozen.sessionID ?? "none"} file=${frozen.file?.path ?? "none"}`,
    )
    return frozen
  }

  return { register, snapshot }
}

export const commandContextRegistry = createCommandContextRegistry()
