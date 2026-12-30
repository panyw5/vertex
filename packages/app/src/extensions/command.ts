import type { CommandContext, ExtensionCommandSource } from "./context"

export function createExtensionCommandHandler(input: {
  extensionID: string
  commandID: string
  title: string
  run(source?: ExtensionCommandSource, context?: CommandContext): void | Promise<void>
  toast(input: { variant: "error"; title: string; description: string }): unknown
}) {
  return async (source?: ExtensionCommandSource, context?: CommandContext): Promise<void> => {
    console.debug(
      `[extension-host] command run id=${input.extensionID} command=${input.commandID} source=${source ?? "none"} directory=${context?.directory ?? "none"} session=${context?.sessionID ?? "none"} file=${context?.file?.path ?? "none"}`,
    )
    try {
      await input.run(source, context)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(
        `[extension-host] command failed id=${input.extensionID} command=${input.commandID} error=${message}`,
      )
      input.toast({ variant: "error", title: input.title, description: message })
    }
  }
}

export function createExtensionCommandPlaceholder(input: {
  id: string
  snapshot(): CommandContext
  activate(): Promise<void>
  resolve(): ((source?: ExtensionCommandSource, context?: CommandContext) => Promise<void>) | undefined
}) {
  return async (source?: ExtensionCommandSource): Promise<void> => {
    const context = input.snapshot()
    console.debug(
      `[extension-host] command placeholder select id=${input.id} source=${source ?? "none"} directory=${context.directory ?? "none"} session=${context.sessionID ?? "none"} file=${context.file?.path ?? "none"}`,
    )
    await input.activate()
    const live = input.resolve()
    if (live) await live(source, context)
    else console.warn(`[extension-host] command unavailable id=${input.id}`)
  }
}
