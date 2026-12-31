import { createRoot, getOwner, untrack } from "solid-js"
import type { MarkdownFenceInput, MarkdownFenceRenderer, MarkdownFenceReport } from "../context/markdown-fence"
import { insideMarkdownEnhancement, markdownEnhancement, markdownEnhancementKey } from "./markdown-enhancement"

export const fencePreviewSelector = '[data-slot="markdown-fence-preview"]'
export const markdownCodeSourceSelector = ":scope > pre > code"
const visiblePreviewSelector = `${fencePreviewSelector}[data-view="preview"]:not([data-error])`

export function markdownFenceHidesSource(wrapper: Element) {
  const host = wrapper.querySelector(`:scope > ${visiblePreviewSelector}`)
  return !!host && !!markdownEnhancementKey(host)
}

export function readLang(code: Element) {
  return (code.getAttribute("class") ?? "").match(/(?:^|\s)language-([^\s]+)/)?.[1]
}

type Labels = { preview: string; source: string; failed: string; retry: string }
type Resolve = (language: string) => MarkdownFenceRenderer | undefined
type Candidate = MarkdownFenceInput & { wrapper: HTMLElement; renderer: MarkdownFenceRenderer }
type Mount = Candidate & {
  toggle: HTMLButtonElement
  dispose?: () => void
  report?: MarkdownFenceReport
  error?: { message: HTMLElement; retry: HTMLButtonElement }
  retryRequested?: boolean
}

function log(action: string, { language, code }: MarkdownFenceInput) {
  console.debug(`[code-fence] ${action} language=${JSON.stringify(language)} length=${code.length}`)
}

function warn(action: string, { language, code }: MarkdownFenceInput) {
  // Errors from a renderer may include its input, so never log the exception.
  console.warn(`[code-fence] ${action} language=${JSON.stringify(language)} length=${code.length}`)
}

function source(wrapper: Element) {
  const node = wrapper.querySelector(markdownCodeSourceSelector)
  if (!node) return
  const language = readLang(node)?.toLowerCase()
  if (!language) return
  return { language, code: node.textContent ?? "" }
}

export function createMarkdownFences(
  requestRetry: () => void,
  sourceShown: (wrapper: HTMLElement) => void = () => {},
  sourceChanged: () => void = () => {},
) {
  const owner = getOwner()
  const mounts = new Map<HTMLElement, Mount>()
  let observer: MutationObserver | undefined

  function dispose(mount: Mount) {
    const cleanup = mount.dispose
    mount.dispose = undefined
    mount.report = undefined
    if (!cleanup) return
    try {
      untrack(cleanup)
    } catch {
      warn("preview cleanup failed", mount)
    }
  }

  function remove(host: HTMLElement, mount: Mount, reason: string) {
    const wasHidingSource = host.parentElement === mount.wrapper && host.matches(visiblePreviewSelector)
    mounts.delete(host)
    log(`dispose: ${reason}`, mount)
    dispose(mount)
    host.remove()
    mount.toggle.remove()
    if (wasHidingSource && mount.wrapper.isConnected) sourceShown(mount.wrapper)
    if (mounts.size === 0) {
      observer?.disconnect()
      observer = undefined
    }
  }

  function attached(root: HTMLElement, host: HTMLElement, mount: Mount) {
    return (
      root.contains(mount.wrapper) &&
      host.parentElement === mount.wrapper &&
      mount.toggle.parentElement === mount.wrapper
    )
  }

  // A Markdown commit can legitimately change the source under a mounted preview.
  function prune(root: HTMLElement, resolve?: Resolve, onSourceChanged?: () => void) {
    for (const [host, mount] of mounts) {
      const input = root.contains(mount.wrapper) ? source(mount.wrapper) : undefined
      const changed = input?.language !== mount.language || input.code !== mount.code
      if (changed) onSourceChanged?.()
      if (!attached(root, host, mount)) {
        remove(host, mount, "block removed")
        continue
      }
      if (changed) {
        remove(host, mount, "source changed")
      } else if (resolve && resolve(mount.language) !== mount.renderer) {
        remove(host, mount, "renderer changed")
      }
    }
  }

  function updateControls(host: HTMLElement, mount: Mount, labels: Labels) {
    // A toggle's visible text must match its name; aria-pressed carries the on/off state.
    mount.toggle.textContent = labels.preview
    mount.toggle.removeAttribute("aria-label")
    mount.toggle.setAttribute("aria-pressed", String(host.dataset.view === "preview"))
    mount.toggle.disabled = host.hasAttribute("data-error")
    if (mount.error) {
      mount.error.message.textContent = labels.failed
      mount.error.retry.textContent = labels.retry
    }
  }

  function render(host: HTMLElement, mount: Mount, labels: Labels) {
    mount.retryRequested = false
    mount.error = undefined
    delete host.dataset.error
    host.replaceChildren()
    host.dataset.view = "preview"
    log("mount", mount)
    const { code, language, renderer } = mount
    const report: MarkdownFenceReport = {
      failed() {
        if (mount.report !== report || host.hasAttribute("data-error")) return
        log("renderer reported failure", mount)
        host.dataset.error = "true"
        host.dataset.view = "source"
        mount.toggle.disabled = true
        mount.toggle.setAttribute("aria-pressed", "false")
        sourceShown(mount.wrapper)
      },
      recovered() {
        if (mount.report !== report || !host.hasAttribute("data-error")) return
        log("renderer recovered", mount)
        delete host.dataset.error
        host.dataset.view = "preview"
        mount.toggle.disabled = false
        mount.toggle.setAttribute("aria-pressed", "true")
      },
    }
    mount.report = report
    // Capture the owner disposer before calling the renderer so a partial mount
    // can still clean up Solid computations and onCleanup callbacks if it throws.
    let failed = false
    createRoot((cleanup) => {
      mount.dispose = cleanup
      try {
        const unmount = renderer(host, { code, language }, report)
        mount.dispose = () => {
          try {
            unmount()
          } finally {
            cleanup()
          }
        }
      } catch {
        failed = true
      }
    }, owner)

    if (failed) {
      warn("preview mount failed", mount)
      dispose(mount)
      host.dataset.view = "source"
      host.dataset.error = "true"
      const message = host.ownerDocument.createElement("span")
      message.setAttribute("role", "status")
      const retry = host.ownerDocument.createElement("button")
      retry.type = "button"
      retry.dataset.slot = "markdown-fence-retry"
      retry.onclick = () => {
        if (!mounts.has(host) || mount.retryRequested) return
        log("retry requested", mount)
        mount.retryRequested = true
        requestRetry()
      }
      mount.error = { message, retry }
      host.replaceChildren(message, retry)
    }
    updateControls(host, mount, labels)
    if (failed) sourceShown(mount.wrapper)
  }

  return {
    prune,
    clear(reason: string) {
      for (const [host, mount] of mounts) remove(host, mount, reason)
    },
    candidates(root: HTMLElement, resolve: Resolve) {
      const candidates: Candidate[] = []
      for (const wrapper of root.querySelectorAll<HTMLElement>('[data-component="markdown-code"]')) {
        if (insideMarkdownEnhancement(wrapper, fencePreviewSelector)) continue
        const input = source(wrapper)
        if (!input) continue
        if (input.code.length > 100_000) {
          log("skip oversized source", input)
          continue
        }
        const renderer = resolve(input.language)
        if (renderer) candidates.push({ wrapper, ...input, renderer })
      }
      return candidates
    },
    sync(root: HTMLElement, candidates: Candidate[], labels: Labels) {
      prune(root, undefined, sourceChanged)
      const byWrapper = new Map(Array.from(mounts, ([host, mount]) => [mount.wrapper, { host, mount }] as const))
      for (const candidate of candidates) {
        const input = root.contains(candidate.wrapper) ? source(candidate.wrapper) : undefined
        if (input?.language !== candidate.language || input.code !== candidate.code) {
          log("skip stale idle candidate", candidate)
          sourceChanged()
          continue
        }
        const existing = byWrapper.get(candidate.wrapper)
        if (existing) {
          if (existing.mount.retryRequested) render(existing.host, existing.mount, labels)
          else updateControls(existing.host, existing.mount, labels)
          continue
        }
        const { wrapper, language } = candidate
        const host = markdownEnhancement(root.ownerDocument.createElement("div"))
        host.dataset.slot = "markdown-fence-preview"
        host.dataset.language = language
        const toggle = markdownEnhancement(root.ownerDocument.createElement("button"))
        toggle.type = "button"
        toggle.dataset.slot = "markdown-fence-toggle"
        const mount = { ...candidate, toggle }
        mounts.set(host, mount)
        wrapper.appendChild(toggle)
        wrapper.appendChild(host)
        toggle.onclick = () => {
          if (!mounts.has(host) || host.hasAttribute("data-error")) return
          host.dataset.view = host.dataset.view === "preview" ? "source" : "preview"
          toggle.setAttribute("aria-pressed", String(host.dataset.view === "preview"))
          log(`show ${host.dataset.view}`, mount)
          if (host.dataset.view === "source") sourceShown(wrapper)
        }
        render(host, mount, labels)
      }

      if (!observer && mounts.size && typeof MutationObserver !== "undefined") {
        observer = new MutationObserver((changes) => {
          if (
            !changes.some(({ target }) => {
              const element = target instanceof Element ? target : target.parentElement
              return !element || !insideMarkdownEnhancement(element, fencePreviewSelector)
            })
          )
            return
          untrack(() => prune(root, undefined, sourceChanged))
        })
        observer.observe(root, { childList: true, subtree: true, characterData: true, attributeFilter: ["class"] })
      }
    },
  }
}
