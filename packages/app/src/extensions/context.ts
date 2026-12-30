import { runWithOwner, type Accessor, type Component, type Owner } from "solid-js"
import type { ToolPart } from "@opencode-ai/sdk/v2"
import type { ToolProps } from "@opencode-ai/ui/message-part"
import type { FileViewerProps } from "@opencode-ai/ui/file-viewer-registry"
import type { ExtensionPanelProps } from "./panel-registry"
import type { ExtensionInfo } from "./types"
import type { Disposable } from "./types"
import { codeFenceDeclarations } from "./code-fence-declarations"
import type { CompletionContribution } from "./completion-registry"

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export type { CompletionContribution } from "./completion-registry"

export type FileViewerContribution = {
  id: string
  component: Component<FileViewerProps>
}

export type ExtensionCommandSource = "palette" | "keybind" | "slash" | "menu" | "status"

export type ToolRendererContribution = {
  tool: string
  component: Component<ToolProps>
  estimateHeight?: (input: { part: ToolPart; width: number; viewportWidth?: number; open: boolean }) => number
}

export type PanelContribution = {
  id: string
  component: Component<ExtensionPanelProps>
}

export type CodeFenceProps = {
  readonly language: string
  readonly code: string
  reportError(error?: unknown): void
}
export type CodeFenceContribution = { id: string; component: Component<CodeFenceProps> }

export type CommandContext = {
  readonly directory?: string
  readonly sessionID?: string
  readonly file?: { readonly directory: string; readonly path: string }
}

export type CommandContribution = {
  id: string
  run(source?: ExtensionCommandSource, context?: CommandContext): void | Promise<void>
}

export type StatusItemTone = "neutral" | "info" | "success" | "warning" | "error"

export type StatusItemState = {
  text: string
  tooltip?: string
  tone?: StatusItemTone
  visible?: boolean
}

export type StatusItemHandle = Disposable & {
  update(state: StatusItemState): void
}

export type StatusItemContribution = {
  id: string
}

export type MenuTarget =
  | {
      readonly kind: "file"
      readonly directory: string
      readonly path: string
      readonly sessionID?: string
      readonly line?: number
      readonly endLine?: number
    }
  | {
      readonly kind: "session"
      readonly directory: string
      readonly sessionID: string
    }

export type MenuTargetKind = MenuTarget["kind"]

export type MenuInvocation = {
  readonly target: MenuTarget
  readonly signal: AbortSignal
}

export type MenuAction = {
  id: string
  run(input: MenuInvocation): void | Promise<void>
}

// Mirrors extension-kit/src/web.ts, like the other host contribution types.
// The app project does not depend on the SDK package.
export type AnswerAction = {
  id: string
  run(input: AnswerInvocation): void | Promise<void>
}

export type AnswerInvocation = {
  readonly directory: string
  readonly sessionID: string
  readonly turnID: string
  readonly text: string
  readonly signal: AbortSignal
  readonly panels: {
    open(id: string, options: { key: string; state?: Record<string, string> }): Promise<void>
  }
}

export type Composer = { insertText(text: string): Promise<void> }

export type ComposerInvocation = {
  readonly directory: string
  readonly sessionID: string | undefined
  readonly signal: AbortSignal
  readonly composer: Composer
}

export type ComposerAction = {
  id: string
  run(input: ComposerInvocation): void | Promise<void>
}

export type WebExtensionContext = Partial<ReturnType<import("./host-services").HostServices>> & {
  readonly id: string
  readonly version: string
  readonly signal: AbortSignal
  readonly fileViewers: { register(contribution: FileViewerContribution): Disposable }
  readonly toolRenderers: { register(contribution: ToolRendererContribution): Disposable }
  readonly panels: { register(contribution: PanelContribution): Disposable }
  readonly commands: { register(contribution: CommandContribution): Disposable }
  readonly answerActions?: { register(action: AnswerAction): Disposable }
  readonly composerActions?: { register(action: ComposerAction): Disposable }
  readonly menus?: { register(action: MenuAction): Disposable }
  readonly statusItems?: { register(contribution: StatusItemContribution): StatusItemHandle }
  readonly codeFences?: { register(contribution: CodeFenceContribution): Disposable }
  readonly completions: { register(contribution: CompletionContribution): Disposable }
  readonly assets: { url(relativePath: string): string }
  readonly log: Record<"debug" | "info" | "warn" | "error", (message: string) => void>
  // Bridge to the extension's server part. The host supplies the transport,
  // auth and event stream; see specs/extensions design.md §5.4-§5.6.
  readonly rpc: {
    call<T = unknown>(
      method: string,
      input?: unknown,
      options?: { directory?: string; signal?: AbortSignal; timeoutMs?: number },
    ): Promise<T>
  }
  readonly events: {
    on(name: string, listener: (data: unknown, meta: { directory?: string }) => void): Disposable
  }
  readonly settings: {
    // Reads the server-provided settings snapshot. Secret values are always
    // the mask; extensions never see plaintext.
    get<T = unknown>(key: string): Accessor<T | undefined>
    // Sends a partial patch. Keys whose value is the secret mask are stripped
    // before the request, so an unchanged masked value is never echoed back.
    update(patch: Record<string, unknown>): Promise<void>
  }
}

export type ContextDeps = {
  manifest: ExtensionInfo
  owner: Owner
  valid(): boolean
  signal?: AbortSignal
  subscriptions: Disposable[]
  registerViewer(contribution: FileViewerContribution): () => void
  registerToolRenderer(contribution: ToolRendererContribution): () => void
  registerPanel(contribution: PanelContribution): () => void
  registerCommand(contribution: CommandContribution): () => void
  registerAnswerAction?: (action: AnswerAction) => () => void
  registerComposerAction?: (action: ComposerAction) => () => void
  registerMenuAction?: (action: MenuAction) => () => void
  registerStatusItem?: (contribution: StatusItemContribution) => StatusItemHandle
  registerCodeFence?: (contribution: CodeFenceContribution) => () => void
  registerCompletion(contribution: CompletionContribution): () => void
  callRpc(input: {
    method: string
    input?: unknown
    directory?: string
    signal?: AbortSignal
    timeoutMs?: number
  }): Promise<unknown>
  listenEvents(name: string, listener: (data: unknown, meta: { directory?: string }) => void): () => void
  readSetting(key: string): unknown
  updateSettings(patch: Record<string, unknown>, signal: AbortSignal): Promise<void>
}

export function extensionViewerID(extensionID: string, viewerID: string) {
  return `ext.${extensionID}.${viewerID}`
}

export function extensionCommandID(extensionID: string, commandID: string) {
  return `ext.${extensionID}.${commandID}`
}

export function declaredViewer(manifest: ExtensionInfo, id: string) {
  return manifest.contributes.fileViewers?.find((viewer) => viewer.id === id)
}

export function declaredToolRenderer(manifest: ExtensionInfo, tool: string) {
  return manifest.contributes.toolRenderers?.find((renderer) => renderer.tool === tool)
}

export function declaredPanel(manifest: ExtensionInfo, id: string) {
  return manifest.contributes.panels?.find((panel) => panel.id === id)
}

export function declaredCommand(manifest: ExtensionInfo, id: string) {
  return manifest.contributes.commands?.find((command) => command.id === id)
}

export function declaredAnswerAction(manifest: ExtensionInfo, id: string) {
  return manifest.contributes.answerActions?.find((action) => action.id === id)
}

export function declaredMenu(manifest: ExtensionInfo, id: string) {
  return manifest.contributes.menus?.find((menu) => menu.id === id)
}

export function declaredStatusItem(manifest: ExtensionInfo, id: string) {
  return manifest.contributes.statusItems?.find((item) => item.id === id)
}

export function declaredCompletion(manifest: ExtensionInfo, id: string) {
  return manifest.contributes.completions?.find((completion) => completion.id === id)
}

// Settle promptly on abort, even if the underlying operation ignores its signal.
export async function runWithExtensionSignal<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let abort: (() => void) | undefined
  try {
    const result = await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener("abort", abort, { once: true })
      run().then(resolve, reject)
    })
    signal.throwIfAborted()
    return result
  } finally {
    if (abort) signal.removeEventListener("abort", abort)
  }
}

export function makeExtensionContext(deps: ContextDeps): WebExtensionContext {
  // Keep standalone context fixtures/callers working without a runtime owner.
  const signal = deps.signal ?? new AbortController().signal
  const valid = () => !signal.aborted && deps.valid()
  const assertValid = () => {
    signal.throwIfAborted()
    if (!valid()) throw new Error(`Extension activation is stale: ${deps.manifest.id}`)
  }

  const add = (dispose: () => void) => {
    let disposed = false
    const item = {
      dispose() {
        if (disposed) return
        disposed = true
        dispose()
      },
    }
    // A host callback can synchronously deactivate while allocating a handle.
    if (valid()) deps.subscriptions.push(item)
    else item.dispose()
    return item
  }

  const log = (level: "debug" | "info" | "warn" | "error", message: string) => {
    console[level](`[ext:${deps.manifest.id}] ${message}`)
  }

  const registerDeclared = (guard: () => boolean, undeclared: string, failed: string, register: () => () => void) => {
    assertValid()
    if (!guard()) throw new Error(undeclared)
    // runWithOwner routes a thrown error to the owner's error handler (the
    // app-level boundary) instead of rethrowing it. Capture it here so a host
    // registry rejection fails only this extension's activation.
    let error: unknown
    let threw = false
    const dispose = runWithOwner(deps.owner, () => {
      try {
        return register()
      } catch (cause) {
        threw = true
        error = cause
      }
    })
    if (threw) {
      console.warn(`[ext:${deps.manifest.id}] registration rejected by host: ${errorText(error)}`)
      throw error
    }
    if (!dispose) throw new Error(failed)
    return add(dispose)
  }
  const registerAnswerAction = deps.registerAnswerAction
  const registerComposerAction = deps.registerComposerAction
  const registerMenuAction = deps.registerMenuAction
  const registerStatusItem = deps.registerStatusItem
  const registerCodeFence = deps.registerCodeFence

  return {
    id: deps.manifest.id,
    version: deps.manifest.version,
    signal,
    fileViewers: {
      register(contribution) {
        return registerDeclared(
          () => !!declaredViewer(deps.manifest, contribution.id),
          `Extension registered undeclared file viewer: ${contribution.id}`,
          `Extension viewer registration failed: ${deps.manifest.id}`,
          () => deps.registerViewer(contribution),
        )
      },
    },
    toolRenderers: {
      register(contribution) {
        return registerDeclared(
          () => !!declaredToolRenderer(deps.manifest, contribution.tool),
          `Extension registered undeclared tool renderer: ${contribution.tool}`,
          `Extension tool renderer registration failed: ${deps.manifest.id}`,
          () => deps.registerToolRenderer(contribution),
        )
      },
    },
    panels: {
      register(contribution) {
        return registerDeclared(
          () => !!declaredPanel(deps.manifest, contribution.id),
          `Extension registered undeclared panel: ${contribution.id}`,
          `Extension panel registration failed: ${deps.manifest.id}`,
          () => deps.registerPanel(contribution),
        )
      },
    },
    commands: {
      register(contribution) {
        return registerDeclared(
          () => !!declaredCommand(deps.manifest, contribution.id),
          `Extension registered undeclared command: ${contribution.id}`,
          `Extension command registration failed: ${deps.manifest.id}`,
          () => deps.registerCommand(contribution),
        )
      },
    },
    answerActions: registerAnswerAction && {
      register(action) {
        return registerDeclared(
          () => !!declaredAnswerAction(deps.manifest, action.id),
          `Extension registered undeclared answer action: ${action.id}`,
          `Extension answer action registration failed: ${deps.manifest.id}`,
          () => registerAnswerAction(action),
        )
      },
    },
    composerActions: registerComposerAction && {
      register(action) {
        return registerDeclared(
          () => !!deps.manifest.contributes.composerActions?.some((entry) => entry.id === action.id),
          `Extension registered undeclared composer action: ${action.id}`,
          `Extension composer action registration failed: ${deps.manifest.id}`,
          () => registerComposerAction(action),
        )
      },
    },
    menus: registerMenuAction && {
      register(action) {
        return registerDeclared(
          () => !!declaredMenu(deps.manifest, action.id),
          `Extension registered undeclared menu action: ${action.id}`,
          `Extension menu action registration failed: ${deps.manifest.id}`,
          () => registerMenuAction(action),
        )
      },
    },
    statusItems: registerStatusItem && {
      register(contribution) {
        assertValid()
        if (!declaredStatusItem(deps.manifest, contribution.id)) {
          throw new Error(`Extension registered undeclared status item: ${contribution.id}`)
        }
        let error: unknown
        let threw = false
        const handle = runWithOwner(deps.owner, () => {
          try {
            return registerStatusItem(contribution)
          } catch (cause) {
            threw = true
            error = cause
          }
        })
        if (threw) {
          console.warn(`[ext:${deps.manifest.id}] registration rejected by host: ${errorText(error)}`)
          throw error
        }
        if (!handle) throw new Error(`Extension status item registration failed: ${deps.manifest.id}`)
        const subscription = add(() => handle.dispose())
        return {
          update(state) {
            if (!valid()) return
            handle.update(state)
          },
          dispose() {
            subscription.dispose()
          },
        }
      },
    },
    codeFences: registerCodeFence && {
      register(contribution) {
        return registerDeclared(
          () => !!codeFenceDeclarations(deps.manifest).find((entry) => entry.id === contribution.id),
          `Extension registered undeclared code fence: ${contribution.id}`,
          `Extension code fence registration failed: ${deps.manifest.id}`,
          () => registerCodeFence(contribution),
        )
      },
    },
    completions: {
      register(contribution) {
        return registerDeclared(
          () => !!declaredCompletion(deps.manifest, contribution.id),
          `Extension registered undeclared completion: ${contribution.id}`,
          `Extension completion registration failed: ${deps.manifest.id}`,
          () => deps.registerCompletion(contribution),
        )
      },
    },
    assets: {
      url(relativePath) {
        const base = deps.manifest.web?.base
        if (!base) throw new Error(`Extension has no web asset base: ${deps.manifest.id}`)
        const url = new URL(relativePath.replace(/^\/+/, ""), base)
        if (url.origin !== new URL(base).origin) {
          throw new Error(`Extension asset origin mismatch: ${deps.manifest.id}`)
        }
        return url.href
      },
    },
    log: {
      debug: (message) => log("debug", message),
      info: (message) => log("info", message),
      warn: (message) => log("warn", message),
      error: (message) => log("error", message),
    },
    rpc: {
      async call<T>(
        method: string,
        input?: unknown,
        options?: { directory?: string; signal?: AbortSignal; timeoutMs?: number },
      ): Promise<T> {
        assertValid()
        const caller = options?.signal
        const request = caller && deps.signal ? AbortSignal.any([signal, caller]) : caller ?? signal
        const result = await runWithExtensionSignal(request, () =>
          deps.callRpc({ method, input, directory: options?.directory, signal: request, timeoutMs: options?.timeoutMs }),
        )
        assertValid()
        request.throwIfAborted()
        return result as T
      },
    },
    events: {
      on(name, listener) {
        assertValid()
        let listening = true
        const unlisten = deps.listenEvents(name, (data, meta) => {
          if (listening && valid()) listener(data, meta)
        })
        return add(() => {
          listening = false
          unlisten()
        })
      },
    },
    settings: {
      // A plain accessor over the host's settings snapshot: it reads the
      // reactive sources on every call, so consumers stay live in the client
      // build without requiring a memo owner at creation time.
      get<T>(key: string): Accessor<T | undefined> {
        return () => (valid() ? (deps.readSetting(key) as T | undefined) : undefined)
      },
      async update(patch) {
        assertValid()
        await runWithExtensionSignal(signal, () => deps.updateSettings(patch, signal))
        assertValid()
      },
    },
  }
}
