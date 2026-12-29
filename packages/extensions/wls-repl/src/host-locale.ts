import type { ExtensionContext } from "@opencode-ai/extension-kit/web"

// Hosts built before the locale API may lack both fields at runtime.
export type LocaleContext = Partial<Pick<ExtensionContext, "host" | "signal">>

function observeDocumentLocale(update: (locale: string) => void) {
  const root = document.documentElement
  const refresh = () => update(root.lang || "en")
  const observer = new MutationObserver(refresh)
  observer.observe(root, { attributes: true, attributeFilter: ["lang"] })
  refresh()
  return () => observer.disconnect()
}

export function watchLocale(
  context: LocaleContext | undefined,
  update: (locale: string) => void,
  legacy = observeDocumentLocale,
) {
  const { host, signal } = context ?? {}
  let active = true
  let unsubscribe: (() => void) | undefined
  const stop = () => {
    if (!active) return
    active = false
    signal?.removeEventListener("abort", stop)
    unsubscribe?.()
  }
  if (signal?.aborted) return stop
  const publish = (locale: string) => {
    if (active) update(locale)
  }
  signal?.addEventListener("abort", stop, { once: true })
  try {
    const off = host ? host.onChange(({ locale }) => publish(locale)) : legacy(publish)
    // The subscription can synchronously trigger abort before returning its disposer.
    if (active) unsubscribe = off
    else off()
    if (host && active) publish(host.snapshot().locale)
  } catch (error) {
    stop()
    throw error
  }
  return stop
}
