import type { MarkdownFenceRenderer, MarkdownFenceResolver } from "@opencode-ai/ui/context/markdown-fence"
import {
  createComponent,
  createEffect,
  createMemo,
  createSignal,
  ErrorBoundary,
  getOwner,
  onCleanup,
  runWithOwner,
  Show,
  untrack,
  type Owner,
} from "solid-js"
import { insert, render } from "solid-js/web"
import { codeFenceDeclarations } from "./code-fence-declarations"
import type { CodeFenceContribution } from "./context"
import type { ExtensionInfo } from "./types"

type Options = {
  owner: Owner
  disabled(): boolean
  active(id: string): boolean
  failed(id: string): boolean
  activate(id: string): Promise<void>
  label(key: "loading" | "failed" | "retry"): string
}

type Phase = "idle" | "loading" | "ready" | "failed"

export function codeFenceErrorName(error: unknown) {
  try {
    const name = error instanceof Error ? error.name : undefined
    if (typeof name === "string" && /^[A-Za-z_$][\w$]{0,63}$/.test(name)) return name
  } catch {
    // An extension can supply an error with a throwing name getter.
  }
  return "UnknownError"
}

export function createCodeFences(options: Options) {
  type Registration = { component: CodeFenceContribution["component"]; valid(): boolean }
  type Definition = {
    id: string
    renderers: Map<string, MarkdownFenceRenderer>
    phase(): Phase
    setPhase(phase: Phase): void
    pending?: Promise<void>
  }
  const [definitions, setDefinitions] = createSignal<ReadonlyMap<string, Definition>>(new Map())
  const [registrations, setRegistrations] = createSignal<ReadonlyMap<string, Registration>>(new Map())
  const warned = new Set<string>()
  const mounted = new Set<() => void>()
  onCleanup(() => {
    for (const dispose of mounted) dispose()
  })

  const winners = createMemo(() => {
    const result = new Map<string, MarkdownFenceRenderer>()
    if (options.disabled()) return result
    for (const id of [...definitions().keys()].sort()) {
      for (const [language, renderer] of definitions().get(id)!.renderers) {
        if (!result.has(language)) {
          result.set(language, renderer)
          continue
        }
        const key = `${id}/${language}`
        if (warned.has(key)) continue
        warned.add(key)
        console.warn(`[code-fence] conflicting declaration ignored id=${id} language=${language}`)
      }
    }
    return result
  })
  const resolver: MarkdownFenceResolver = { resolve: (language) => winners().get(language.toLowerCase()) }
  const keyFor = (id: string, fence: string) => JSON.stringify([id, fence])

  const remove = (id: string) => {
    if (!untrack(definitions).has(id)) return
    setDefinitions((current) => {
      const next = new Map(current)
      next.delete(id)
      return next
    })
    console.debug(`[code-fence] removed id=${id}`)
  }

  function createRenderer(definition: Definition, fence: string, language: string): MarkdownFenceRenderer {
    const id = definition.id
    const key = keyFor(id, fence)
    const renderer: MarkdownFenceRenderer = (host, input, report) => {
      const current = () => resolver.resolve(language) === renderer
      if (!untrack(current) || input.code.length > 100_000 || input.language.toLowerCase() !== language) {
        throw new Error("Code preview is unavailable")
      }

      let live = true
      let mounting = true
      let initialError = false
      let reportedFailure = false
      const markFailed = () => {
        if (!live || reportedFailure) return
        reportedFailure = true
        untrack(() => report.failed())
      }
      const recover = () => {
        if (!live || !reportedFailure) return
        reportedFailure = false
        console.debug(`[code-fence] recovered id=${id} fence=${fence}`)
        untrack(() => report.recovered())
      }
      const phase = () => {
        const shared = definition.phase()
        if (shared === "loading") return shared
        if (options.failed(id)) return "failed"
        return options.active(id) ? "ready" : shared
      }
      const start = () => {
        if (!live || !untrack(current) || definition.pending) return
        const available = () => definitions().get(id) === definition && !options.disabled()
        console.debug(`[code-fence] activating id=${id} fence=${fence}`)
        definition.pending = Promise.resolve()
          .then(async () => {
            if (available()) await options.activate(id)
          })
          .then(
            () => {
              definition.pending = undefined
              if (available()) definition.setPhase("ready")
              else definition.setPhase("idle")
            },
            (error) => {
              definition.pending = undefined
              if (!available()) {
                definition.setPhase("idle")
                return
              }
              console.debug(`[code-fence] activation failed id=${id} fence=${fence} name=${codeFenceErrorName(error)}`)
              definition.setPhase("failed")
            },
          )
        definition.setPhase("loading")
      }
      const status = () => {
        const text = host.ownerDocument.createElement("div")
        text.className = "px-3 py-2 text-12-regular text-text-weak"
        text.setAttribute("role", "status")
        text.textContent = options.label("loading")
        return text
      }
      const failure = (retry?: () => void) => {
        if (!initialError) markFailed()
        const node = status()
        node.textContent = options.label("failed")
        if (!retry) return node
        const button = host.ownerDocument.createElement("button")
        button.type = "button"
        button.className = "ml-2 underline"
        button.textContent = options.label("retry")
        button.onclick = retry
        node.append(button)
        return node
      }
      const registration = () => {
        const entry = registrations().get(key)
        return entry?.valid() ? entry : undefined
      }
      const component = (entry: Registration) => {
        const [reportedError, setReportedError] = createSignal(false)
        return Show({
          get when() {
            return !reportedError()
          },
          get fallback() {
            return failure(() => setReportedError(false))
          },
          get children() {
            return createComponent(ErrorBoundary, {
              fallback: (error, reset) => {
                console.debug(`[code-fence] component failed id=${id} fence=${fence} name=${codeFenceErrorName(error)}`)
                if (mounting) initialError = true
                return failure(reset)
              },
              get children() {
                let currentAttempt = true
                onCleanup(() => {
                  currentAttempt = false
                })
                const scope = host.ownerDocument.createElement("div")
                scope.className = "oc-extension-root"
                scope.dataset.extension = id
                insert(scope, createComponent(entry.component, {
                  language,
                  code: input.code,
                  reportError(error) {
                    if (!live || !currentAttempt || untrack(reportedError)) return
                    console.debug(`[code-fence] component failed id=${id} fence=${fence} name=${codeFenceErrorName(error)}`)
                    setReportedError(true)
                  },
                }))
                createEffect(() => {
                  if (currentAttempt && !reportedError()) recover()
                })
                return scope
              },
            })
          },
        })
      }
      const placeholder = () =>
        Show({
          keyed: true,
          get when() {
            return current()
          },
          get fallback() {
            markFailed()
            return undefined
          },
          get children() {
            return Show({
              keyed: true,
              get when() {
                // A host retry can register independently of our lazy activation.
                return registration()
              },
              get fallback() {
                const state = phase()
                if (state === "idle" || state === "loading") return status()
                if (state === "failed") return failure(start)
                // Activating an already active runtime won't register a missing fence.
                console.debug(`[code-fence] missing registration id=${id} fence=${fence}`)
                return failure()
              },
              children: component,
            })
          },
        })
      const unmount = runWithOwner(getOwner() ?? options.owner, () => render(placeholder, host))
      mounting = false
      const dispose = () => {
        if (!live) return
        live = false
        mounted.delete(dispose)
        unmount?.()
        console.debug(`[code-fence] unmounted id=${id} fence=${fence}`)
      }
      if (initialError || !unmount) {
        dispose()
        // Throw outside the Solid owner so Markdown can use its sync fallback.
        throw new Error(options.label("failed"))
      }
      mounted.add(dispose)
      console.debug(`[code-fence] mounted id=${id} fence=${fence} language=${language}`)
      if (untrack(phase) === "idle" && !untrack(registration)) start()
      return dispose
    }
    return renderer
  }

  return {
    resolver,
    remove,
    captureActivation(id: string) {
      const definition = untrack(definitions).get(id)
      return (phase: "ready" | "failed") => {
        if (untrack(definitions).get(id) !== definition) return false
        definition?.setPhase(phase)
        return true
      }
    },
    define(manifest: ExtensionInfo) {
      const declarations = codeFenceDeclarations(manifest)
      if (!manifest.enabled || manifest.state !== "ready" || !manifest.web?.entry || !declarations.length) return
      const [phase, setPhase] = createSignal<Phase>("idle")
      const definition: Definition = { id: manifest.id, renderers: new Map(), phase, setPhase }
      for (const { id, languages } of declarations) {
        for (const language of languages) definition.renderers.set(language, createRenderer(definition, id, language))
      }
      setDefinitions((current) => new Map(current).set(manifest.id, definition))
      console.debug(`[code-fence] declared id=${manifest.id} count=${declarations.length}`)
    },
    register(manifest: ExtensionInfo, contribution: CodeFenceContribution, valid: () => boolean) {
      const key = keyFor(manifest.id, contribution.id)
      if (untrack(registrations).get(key)?.valid()) {
        throw new Error(`Extension registered duplicate code fence: ${contribution.id}`)
      }
      const entry = { component: contribution.component, valid }
      setRegistrations((current) => new Map(current).set(key, entry))
      console.debug(`[code-fence] registered id=${manifest.id} fence=${contribution.id}`)
      return () => {
        if (untrack(registrations).get(key) !== entry) return
        setRegistrations((current) => {
          const next = new Map(current)
          next.delete(key)
          return next
        })
        console.debug(`[code-fence] unregistered id=${manifest.id} fence=${contribution.id}`)
      }
    },
  }
}
