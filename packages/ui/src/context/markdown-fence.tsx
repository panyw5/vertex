import { createContext, type Context } from "solid-js"

export type MarkdownFenceInput = { language: string; code: string }

/**
 * Lets a mounted preview tell Markdown that it failed or recovered after the
 * synchronous mount. Markdown owns the view and toggle state; the renderer only
 * reports. `failed()` may be called synchronously before the renderer returns
 * (for example when the registration is already missing); Markdown must apply
 * it once the mount completes. Calls after the preview is disposed are ignored.
 */
export type MarkdownFenceReport = {
  /** Show the source and disable the preview toggle until `recovered()`. */
  failed(): void
  /** The preview is usable again; restore the preview view. */
  recovered(): void
}

/** Mount a preview and return its disposer. May throw synchronously. */
export type MarkdownFenceRenderer = (
  host: HTMLElement,
  input: MarkdownFenceInput,
  report: MarkdownFenceReport,
) => () => void

export type MarkdownFenceResolver = {
  /** Reactive: return the renderer currently available for this lowercase language. */
  resolve(language: string): MarkdownFenceRenderer | undefined
}

export const MarkdownFenceContext: Context<MarkdownFenceResolver | undefined> = createContext<
  MarkdownFenceResolver | undefined
>()
