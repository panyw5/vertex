import type { Accessor, Component } from "solid-js"

export type Disposable = {
  dispose(): void
}

export type ExtensionFile = {
  path: string
  absolutePath: string
  directory: string
  name: string
  extension: string
}

export type FileViewerProps = {
  file: ExtensionFile
  text: Accessor<string | undefined>
  // Bumped on cached text refresh, or file invalidation for self-reading viewers.
  // Self-reading viewers may mount before text is available.
  revision?: Accessor<number>
  readBytes(): Promise<Uint8Array>
  readText(): Promise<string>
  // Replace-mode viewers may mark unsaved changes and register a save action.
  // Preview-mode hosts can omit these capabilities.
  setDirty?(dirty: boolean): void
  // The host hands out a bare disposer function, not a `Disposable` object
  // (see file-viewer-registry.ts `onSave`), so the returned value must be
  // called directly to unregister the handler.
  onSave?(handler: () => Promise<void>): () => void
  // Replaces the host toolbar until disposed or the registering owner cleans
  // up. An older disposer never clears a later registration.
  setToolbar?(element: HTMLElement): () => void
  showSource(): void
}

export type FileViewerContribution = {
  id: string
  component: Component<FileViewerProps>
}

export type CommandSource = "palette" | "keybind" | "slash" | "menu" | "status"

// Structural subset of the host tool part; the host passes its full tool part
// and props, extensions only rely on these fields.
export type ToolRendererPart = {
  tool: string
  state: { status?: string }
  input?: unknown
  metadata?: unknown
}

export type ToolRendererProps = {
  input: Record<string, any>
  metadata: Record<string, any>
  part?: ToolRendererPart
  tool: string
  output?: string
  status?: string
}

export type ToolHeightInput = {
  part: ToolRendererPart
  width: number
  viewportWidth?: number
  open: boolean
}

export type ToolRendererContribution = {
  tool: string
  component: Component<ToolRendererProps>
  estimateHeight?: (input: ToolHeightInput) => number
}

/** Bound to the originating editor. Inserts plain text without submitting the draft. */
export type Composer = {
  insertText(text: string): Promise<void>
}

export type ComposerInvocation = {
  readonly directory: string
  readonly sessionID: string | undefined
  readonly signal: AbortSignal
  /** Single write, using the selection and draft captured at action invocation. */
  readonly composer: Composer
}

export type ComposerAction = {
  id: string
  run(input: ComposerInvocation): void | Promise<void>
}

export type PanelProps = {
  /** Each call inserts into this panel's active session at the current selection. */
  readonly composer?: Composer
  state: Accessor<Record<string, string>>
  setState(patch: Record<string, string>): void
  close(): void
  directory: Accessor<string | undefined>
  sessionID: Accessor<string | undefined>
  readonly key?: Accessor<string | undefined>
}

export type PanelContribution = {
  id: string
  component: Component<PanelProps>
}

/**
 * Frozen snapshot of where the user was when the command fired. Captured
 * synchronously before lazy activation, so it never follows later navigation.
 * Fields are absent outside a session page (home, settings).
 */
export type CommandContext = {
  /** Absolute workspace directory. */
  readonly directory?: string
  readonly sessionID?: string
  /** Active file tab, when the file preview shows one. `path` is relative to `directory`, `/`-separated. */
  readonly file?: { readonly directory: string; readonly path: string }
}

export type CommandContribution = {
  id: string
  /** `source: "menu"` means a host command menu, never an extension context menu (see `menus`). */
  run(source?: CommandSource, context?: CommandContext): void | Promise<void>
}

export type StatusItemTone = "neutral" | "info" | "success" | "warning" | "error"

/**
 * What the host draws for one status item. Plain text only: the host trims and
 * truncates `text` (24 characters) and `tooltip` (500 characters) and never
 * interprets markup. An item stays hidden until its first update.
 */
export type StatusItemState = {
  text: string
  tooltip?: string
  tone?: StatusItemTone
  /** `false` hides the item without disposing it. */
  visible?: boolean
}

export type StatusItemHandle = Disposable & {
  update(state: StatusItemState): void
}

export type StatusItemContribution = { id: string }

/** Where a context-menu item was invoked. New kinds may be added; ignore unknown ones. */
export type MenuTarget =
  | {
      readonly kind: "file"
      /** Absolute workspace directory. */
      readonly directory: string
      /** Relative to `directory`, `/`-separated. Files outside the directory never reach extensions. */
      readonly path: string
      readonly sessionID?: string
      /** 1-based, from file links that cite a line range. */
      readonly line?: number
      readonly endLine?: number
    }
  | {
      readonly kind: "session"
      /** Absolute directory the session belongs to. */
      readonly directory: string
      readonly sessionID: string
    }

export type MenuInvocation = {
  readonly target: MenuTarget
  /** Aborted when the extension is disabled or the target disappears. */
  readonly signal: AbortSignal
}

export type MenuAction = {
  id: string
  run(input: MenuInvocation): void | Promise<void>
}

export type CodeFenceProps = {
  readonly language: string
  readonly code: string
  /** Report a caught preview error so the host can show source and offer a retry. */
  reportError(error?: unknown): void
}
export type CodeFenceContribution = { id: string; component: Component<CodeFenceProps> }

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

// Inline text completion for the session composer ("prompt") and the prompt
// editor dialog ("prompt-editor"). The host renders the caret-anchored menu,
// handles Arrow/Enter/Tab/Escape, applies the edit, and runs Tab-stop
// navigation; the extension only matches text. Providers are queried in
// registration order and the first non-empty result wins.
export type CompletionSurface = "prompt" | "prompt-editor"

export type CompletionQuery = {
  // Plain text of the surface; mention pills count as their text content.
  text: string
  // Collapsed caret offset into `text`.
  caret: number
  surface: CompletionSurface
  // Host UI locale such as "en" or "zh".
  locale: string
}

export type CompletionItem = {
  key: string
  // Rendered in a monospace font.
  label: string
  detail?: string
}

export type CompletionEdit = {
  // Range of the current text to replace.
  start: number
  end: number
  text: string
  // Tab stops relative to the start of `text`. The first one is selected
  // after insertion; Tab after the last one moves to the end of `text`.
  stops?: Array<{ start: number; end: number }>
}

export type CompletionResult = {
  items: CompletionItem[]
  // Called only while text and caret are unchanged since the query.
  // Return nothing to cancel the insertion.
  accept(item: CompletionItem): CompletionEdit | null | undefined
}

export type CompletionContribution = {
  id: string
  match(query: CompletionQuery): CompletionResult | null | undefined | Promise<CompletionResult | null | undefined>
}

// Bridges to the extension's server part. Since the P2 contract the host
// always provides them: `rpc.call` reaches POST /extension/:id/rpc/:method,
// `events.on` receives the extension's `extension.event` payloads, and
// settings read/write the extension's global settings. Secret values are
// masked end to end; a patch never echoes a masked value back to the server.
export type ExtensionRpcOptions = {
  directory?: string
  signal?: AbortSignal
  timeoutMs?: number
}

export type ExtensionRpc = {
  call<T = unknown>(method: string, input?: unknown, options?: ExtensionRpcOptions): Promise<T>
}

export type ExtensionEvents = {
  on(name: string, listener: (data: unknown, meta: { directory?: string }) => void): Disposable
}

export type ExtensionSettings = {
  // Reactive read of the server-provided settings snapshot. Secret values are
  // always the mask placeholder; extensions never see plaintext.
  get<T = unknown>(key: string): Accessor<T | undefined>
  // Sends a partial patch (only the keys being changed). A `null` value
  // removes that key's stored value so the manifest default applies.
  update(patch: Record<string, unknown>): Promise<void>
}

export type ExtensionStore = {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

export type HostSnapshot = Readonly<{ locale: string; theme: string }>

export type ExtensionContext = {
  readonly signal: AbortSignal
  readonly host?: {
    snapshot(): HostSnapshot
    onChange(listener: (snapshot: HostSnapshot) => void): () => void
  }
  readonly storage?: {
    readonly global: ExtensionStore
    workspace(directory: string): ExtensionStore
  }
  readonly id: string
  readonly version: string
  readonly fileViewers: {
    register(contribution: FileViewerContribution): Disposable
  }
  readonly toolRenderers: {
    register(contribution: ToolRendererContribution): Disposable
  }
  readonly panels: {
    register(contribution: PanelContribution): Disposable
  }
  readonly commands: {
    register(contribution: CommandContribution): Disposable
  }
  readonly answerActions?: {
    register(action: AnswerAction): Disposable
  }
  readonly codeFences?: {
    register(contribution: CodeFenceContribution): Disposable
  }
  /** Titlebar status items declared in `contributes.statusItems`. Absent on hosts without status item support. */
  readonly statusItems?: {
    register(contribution: StatusItemContribution): StatusItemHandle
  }
  /** Context-menu items declared in `contributes.menus`. Absent on hosts without menu support. */
  readonly menus?: {
    register(action: MenuAction): Disposable
  }
  readonly composerActions?: {
    register(action: ComposerAction): Disposable
  }
  readonly completions: {
    register(contribution: CompletionContribution): Disposable
  }
  readonly assets: {
    url(relativePath: string): string
  }
  readonly log: {
    debug(message: string): void
    info(message: string): void
    warn(message: string): void
    error(message: string): void
  }
  readonly rpc: ExtensionRpc
  readonly events: ExtensionEvents
  readonly settings: ExtensionSettings
}

export type WebExtension = {
  id: string
  apiVersion: 1
  activate(context: ExtensionContext): void | (() => void) | Promise<void | (() => void)>
}

export function defineWebExtension(extension: WebExtension): WebExtension {
  return extension
}
