import { expect, mock, spyOn, test } from "bun:test"
import { createComponent, createContext, createRenderEffect, createRoot, createSignal, getOwner, onCleanup, onMount, useContext } from "solid-js"
import { isServer } from "solid-js/web"
import { ExtensionActivationManager, type WebExtensionModule } from "./activation"
import { codeFenceDeclarations } from "./code-fence-declarations"
import { createCodeFences } from "./code-fences"
import { makeExtensionContext, type CodeFenceContribution, type WebExtensionContext } from "./context"
import type { ExtensionInfo } from "./types"

const manifest = (id = "example.chart"): ExtensionInfo => ({
  id,
  version: "1.0.0",
  displayName: "Chart",
  enabled: true,
  state: "ready",
  activation: [],
  web: { base: "https://example.test/", entry: "index.js", styles: [], apiVersion: 1 },
  contributes: { codeFences: [{ id: "plot", title: "Chart", languages: ["chart", "plot"] }] },
})

const setup = (options: Partial<Parameters<typeof createCodeFences>[0]> = {}) => createRoot((dispose) => {
  const owner = getOwner()!
  const [disabled, setDisabled] = createSignal(false)
  const fences = createCodeFences({
    owner,
    disabled,
    active: () => true,
    failed: () => false,
    activate: async () => {},
    label: (key) => key,
    ...options,
  })
  const context = (manifest: ExtensionInfo) => makeExtensionContext({
    manifest,
    owner,
    valid: () => true,
    subscriptions: [],
    registerCodeFence: (contribution) => fences.register(manifest, contribution, () => true),
    registerViewer: () => () => {},
    registerToolRenderer: () => () => {},
    registerPanel: () => () => {},
    registerCommand: () => () => {},
    registerCompletion: () => () => {},
    callRpc: async () => undefined,
    listenEvents: () => () => {},
    readSetting: () => undefined,
    updateSettings: async () => {},
  })
  const mount = (host = document.createElement("div"), code = "sample") => {
    const report = { failed: mock(() => {}), recovered: mock(() => {}) }
    return { host, report, dispose: fences.resolver.resolve("CHART")!(host, { language: "CHART", code }, report) }
  }
  return { ...fences, context, setDisabled, dispose, mount }
})

const plot: CodeFenceContribution = { id: "plot", component: (props) => `${props.language}:${props.code}` }
const browserTest = test.skipIf(isServer)
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

test("validates fence IDs, titles and lowercase unique language declarations", () => {
  const item = manifest()
  const [entry] = item.contributes.codeFences!
  expect(codeFenceDeclarations(item)).toEqual([entry])
  for (const bad of [
    [{ ...entry, title: " " }],
    [{ ...entry, languages: [] }],
    [{ ...entry, languages: ["Chart"] }],
    [{ ...entry, languages: ["a".repeat(33)] }],
    [{ ...entry, languages: Array.from({ length: 17 }, (_, i) => `lang${i}`) }],
    [entry, { ...entry, languages: ["other"] }],
    [entry, { ...entry, id: "other" }],
  ]) {
    item.contributes.codeFences = bad
    expect(codeFenceDeclarations(item)).toEqual([])
  }
})

test("registration synchronously rejects undeclared and duplicate IDs", () => {
  const app = setup()
  try {
    const api = app.context(manifest()).codeFences!
    expect(() => api.register({ ...plot, id: "unknown" })).toThrow("undeclared code fence")
    const registration = api.register(plot)
    expect(() => api.register(plot)).toThrow("duplicate code fence")
    registration.dispose()
    registration.dispose()
    expect(api.register(plot)).toBeDefined()
  } finally {
    app.dispose()
  }
})

browserTest("resolves conflicts by extension ID and revokes disabled and removed extensions", () => {
  const app = setup()
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  try {
    const later = manifest("z.chart")
    const earlier = manifest("a.chart")
    app.define(later)
    const fallback = app.resolver.resolve("chart")
    app.define(earlier)
    app.define({ ...manifest("0.chart"), enabled: false })
    const winner = app.resolver.resolve("CHART")
    expect(winner).toBeDefined()
    expect(winner).not.toBe(fallback)
    app.context(earlier).codeFences!.register(plot)
    const preview = app.mount()
    expect(preview.host.firstElementChild?.getAttribute("data-extension")).toBe(earlier.id)
    app.setDisabled(true)
    expect(app.resolver.resolve("chart")).toBeUndefined()
    expect(preview.host.textContent).toBe("")
    app.setDisabled(false)
    app.remove(earlier.id)
    expect(app.resolver.resolve("chart")).toBe(fallback)
    expect(warn.mock.calls.filter(([message]) => String(message).includes("language=chart"))).toHaveLength(1)
    app.remove(later.id)
    expect(app.resolver.resolve("chart")).toBeUndefined()
  } finally {
    warn.mockRestore()
    app.dispose()
  }
})

browserTest("two pending previews share one lazy activation and inherit app context", async () => {
  const label = createContext<string>()
  let calls = 0
  let active = false
  const item = manifest()
  let app!: ReturnType<typeof setup>
  const dispose = createRoot((dispose) => {
    createComponent(label.Provider, {
      value: "context",
      get children() {
        app = setup({
          active: () => active,
          activate: async () => {
            calls++
            app.context(item).codeFences!.register({ ...plot, component: (props) => `${useContext(label)}:${props.code}` })
            active = true
          },
        })
        return undefined
      },
    })
    return dispose
  })
  try {
    app.define(item)
    expect(calls).toBe(0)
    const first = app.mount()
    const second = app.mount()
    expect(first.host.textContent).toBe("loading")
    await tick()
    expect(calls).toBe(1)
    expect(first.host.textContent).toBe("context:sample")
    expect(second.host.textContent).toBe("context:sample")
    expect(app.mount().host.textContent).toBe("context:sample")
    expect(calls).toBe(1)
  } finally {
    app.dispose()
    dispose()
  }
})

browserTest("throws a sanitized error to Markdown when the component fails during mount", () => {
  const app = setup()
  const item = manifest()
  const host = document.createElement("div")
  try {
    app.define(item)
    app.context(item).codeFences!.register({ ...plot, component: () => { throw new Error("private snippet") } })
    expect(() => app.mount(host)).toThrow(/^failed$/)
    expect(host.dataset.view).toBeUndefined()
    expect(host.textContent).toBe("")
  } finally {
    app.dispose()
  }
})

browserTest("activation failure shows source and can be retried", async () => {
  const item = manifest()
  let calls = 0
  const app = setup({
    active: () => false,
    activate: async () => {
      if (++calls === 1) throw new Error("activation failed")
      app.context(item).codeFences!.register(plot)
    },
  })
  try {
    app.define(item)
    const { host, report } = app.mount()
    await tick()
    expect(report.failed).toHaveBeenCalledTimes(1)
    expect(host.dataset.view).toBeUndefined()
    expect(host.dataset.error).toBeUndefined()
    expect(host.textContent).toBe("failedretry")
    host.querySelector("button")!.click()
    expect(host.textContent).toBe("loading")
    expect(report.recovered).not.toHaveBeenCalled()
    await tick()
    expect(calls).toBe(2)
    expect(report.recovered).toHaveBeenCalledTimes(1)
    expect(host.textContent).toBe("chart:sample")
  } finally {
    app.dispose()
  }
})

browserTest("retrying one fence recovers both previews after shared activation fails", async () => {
  const item = manifest()
  let calls = 0
  const app = setup({
    active: () => false,
    activate: async () => {
      if (++calls === 1) throw new Error("activation failed")
      app.context(item).codeFences!.register(plot)
    },
  })
  try {
    app.define(item)
    const first = app.mount()
    const second = app.mount()
    await tick()
    expect(calls).toBe(1)
    expect(second.host.textContent).toBe("failedretry")
    first.host.querySelector("button")!.click()
    await tick()
    expect(calls).toBe(2)
    expect(first.host.textContent).toBe("chart:sample")
    expect(second.host.textContent).toBe("chart:sample")
    expect(first.report.recovered).toHaveBeenCalledTimes(1)
    expect(second.report.recovered).toHaveBeenCalledTimes(1)
  } finally {
    app.dispose()
  }
})

browserTest("a valid registration from host retry recovers failed previews", () => {
  const item = manifest()
  const app = setup({ active: () => false, failed: () => true })
  try {
    app.define(item)
    const first = app.mount()
    const second = app.mount()
    expect(first.host.textContent).toBe("failedretry")
    const [valid, setValid] = createSignal(false)
    app.register(item, plot, valid)
    expect(first.host.textContent).toBe("failedretry")
    setValid(true)
    expect(first.host.textContent).toBe("chart:sample")
    expect(second.host.textContent).toBe("chart:sample")
    expect(first.report.recovered).toHaveBeenCalledTimes(1)
    expect(second.report.recovered).toHaveBeenCalledTimes(1)
  } finally {
    app.dispose()
  }
})

browserTest("host activation becoming ready without a registration ends loading", () => {
  const item = manifest()
  const app = setup({ active: () => false, activate: () => new Promise<void>(() => {}) })
  try {
    app.define(item)
    const finish = app.captureActivation(item.id)
    const { host, report } = app.mount()
    expect(host.textContent).toBe("loading")
    expect(finish("ready")).toBe(true)
    expect(host.textContent).toBe("failed")
    expect(report.failed).toHaveBeenCalledTimes(1)
    expect(report.recovered).not.toHaveBeenCalled()
  } finally {
    app.dispose()
  }
})

for (const outcome of ["success", "failure"] as const) {
  browserTest(`late host activation ${outcome} does not block a replacement fence definition`, async () => {
    const item = manifest()
    const [failed, setFailed] = createSignal(false)
    const oldImport = Promise.withResolvers<WebExtensionModule>()
    const oldImportStarted = Promise.withResolvers<void>()
    const module: WebExtensionModule = {
      default: {
        id: item.id,
        apiVersion: 1,
        activate(context: WebExtensionContext) {
          context.codeFences!.register(plot)
        },
      },
    }
    const lazyActivate = mock(async () => manager.instance.activate(replacement))
    const app = setup({ active: () => manager.instance.active(item.id), failed, activate: lazyActivate })
    const replacement = { ...item, version: "2.0.0", web: { ...item.web!, entry: "new.js" } }
    const manager = createRoot((dispose) => ({
      dispose,
      instance: new ExtensionActivationManager({
        hostOwner: getOwner()!,
        importModule: async (url) => {
          if (url.endsWith("/new.js")) return module
          oldImportStarted.resolve()
          return oldImport.promise
        },
        addStyle: async () => () => {},
        registerViewer: () => () => {},
        registerToolRenderer: () => () => {},
        registerPanel: () => () => {},
        registerCommand: () => () => {},
        registerCompletion: () => () => {},
        registerCodeFence: app.register,
        callRpc: async () => undefined,
        listenEvents: () => () => {},
        readSetting: () => undefined,
        updateSettings: async () => {},
      }),
    }))
    try {
      app.define(item)
      const finish = app.captureActivation(item.id)
      const pending = manager.instance.activate(item).then(
        () => finish("ready"),
        () => {
          if (finish("failed")) setFailed(true)
        },
      )
      await oldImportStarted.promise
      await manager.instance.deactivate(item.id)
      app.define(replacement)
      if (outcome === "success") oldImport.resolve(module)
      else oldImport.reject(new Error("private import failure"))
      await pending

      const { host } = app.mount()
      await tick()
      expect(lazyActivate).toHaveBeenCalledTimes(1)
      expect(host.textContent).toBe("chart:sample")
    } finally {
      await manager.instance.disposeAll()
      app.dispose()
      manager.dispose()
    }
  })
}

browserTest("missing registration on an active runtime has no ineffective retry button", async () => {
  let active = false
  const activate = mock(async () => {
    active = true
  })
  const app = setup({ active: () => active, activate })
  const debug = spyOn(console, "debug").mockImplementation(() => {})
  try {
    app.define(manifest())
    const { host, report } = app.mount(undefined, "private code")
    await tick()
    expect(activate).toHaveBeenCalledTimes(1)
    expect(report.failed).toHaveBeenCalledTimes(1)
    expect(host.textContent).toBe("failed")
    expect(host.querySelector("button")).toBeNull()
    expect(debug).toHaveBeenCalledWith("[code-fence] missing registration id=example.chart fence=plot")
    expect(JSON.stringify(debug.mock.calls)).not.toContain("private code")
  } finally {
    debug.mockRestore()
    app.dispose()
  }
})

browserTest("a caught onMount rejection reports failure and can retry without leaking details", async () => {
  const app = setup()
  const debug = spyOn(console, "debug").mockImplementation(() => {})
  const item = manifest()
  let attempts = 0
  let cleaned = 0
  let staleReport!: (error?: unknown) => void
  try {
    app.define(item)
    app.context(item).codeFences!.register({ ...plot, component: (props) => {
      if (++attempts === 1) {
        staleReport = (error) => props.reportError(error)
        onCleanup(() => cleaned++)
        onMount(() => {
          void Promise.resolve().then(() => { throw new TypeError("private error message") }).catch((error) => {
            props.reportError(error)
          })
        })
      }
      return "preview"
    } })
    const { host, report } = app.mount(undefined, "private code")
    await tick()
    expect(host.textContent).toBe("failedretry")
    expect(cleaned).toBe(1)
    expect(report.failed).toHaveBeenCalledTimes(1)
    expect(debug).toHaveBeenCalledWith("[code-fence] component failed id=example.chart fence=plot name=TypeError")
    expect(JSON.stringify(debug.mock.calls)).not.toMatch(/private error message|private code/)
    host.querySelector("button")!.click()
    staleReport(new Error("stale"))
    expect(report.recovered).toHaveBeenCalledTimes(1)
    expect(report.failed).toHaveBeenCalledTimes(1)
    expect(host.textContent).toBe("preview")
  } finally {
    debug.mockRestore()
    app.dispose()
  }
})

browserTest("falls back and allows retry when a plugin computation throws after mounting", () => {
  const app = setup()
  const item = manifest()
  const [crash, setCrash] = createSignal(false)
  try {
    app.define(item)
    app.context(item).codeFences!.register({ ...plot, component: () => {
      createRenderEffect(() => { if (crash()) throw new Error("private snippet") })
      return "preview"
    } })
    const { host, report } = app.mount()
    setCrash(true)
    expect(report.failed).toHaveBeenCalledTimes(1)
    expect(host.dataset.error).toBeUndefined()
    expect(host.textContent).toBe("failedretry")
    setCrash(false)
    host.querySelector("button")!.click()
    expect(report.recovered).toHaveBeenCalledTimes(1)
    expect(host.textContent).toBe("preview")
  } finally {
    app.dispose()
  }
})

browserTest("unregistering unmounts the active preview immediately", () => {
  const app = setup()
  const item = manifest()
  let cleaned = 0
  try {
    app.define(item)
    const registration = app.context(item).codeFences!.register({ ...plot, component: (props) => {
      onCleanup(() => cleaned++)
      return plot.component(props)
    } })
    const preview = app.mount()
    expect(preview.host.textContent).toBe("chart:sample")
    registration.dispose()
    expect(cleaned).toBe(1)
    expect(preview.report.failed).toHaveBeenCalledTimes(1)
    expect(preview.host.dataset.view).toBeUndefined()
    expect(preview.host.textContent).toBe("failed")
    expect(preview.host.querySelector("button")).toBeNull()
    preview.dispose()
    expect(cleaned).toBe(1)
  } finally {
    app.dispose()
  }
})
