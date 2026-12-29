import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import { createServer, type ViteDevServer } from "vite"
import solid from "vite-plugin-solid"
import type { AssistantMessage, Part, TextPart, UserMessage } from "@opencode-ai/sdk/v2"
import type { MarkdownFenceRenderer, MarkdownFenceReport } from "../context/markdown-fence"

const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

async function flush(condition?: () => boolean, limit = 100) {
  for (let i = 0; i < limit; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (condition?.()) return
  }
}

describe("Markdown component streaming, recovery, math, and 522KB regression", () => {
  let server: ViteDevServer
  let solidJs: typeof import("solid-js")
  let solidWeb: typeof import("solid-js/web")
  let markdownMod: typeof import("./markdown")
  let markedMod: typeof import("../context/marked")
  let i18nMod: typeof import("../context/i18n")
  let fenceMod: typeof import("../context/markdown-fence")
  let fenceDom: typeof import("./markdown-fence")

  beforeAll(async () => {
    server = await createServer({
      configFile: false,
      plugins: [solid({ solid: { generate: "dom" } })],
      resolve: {
        conditions: ["browser", "development"],
        alias: { "@": fileURLToPath(new URL("../../../app/src", import.meta.url)) },
      },
      ssr: {
        resolve: {
          conditions: ["browser", "development"],
          externalConditions: ["browser", "development"],
        },
        noExternal: ["solid-js", "solid-js/web"],
      },
      server: { middlewareMode: true },
      appType: "custom",
      logLevel: "silent",
    })
    solidJs = (await server.ssrLoadModule("solid-js")) as typeof import("solid-js")
    solidWeb = (await server.ssrLoadModule("solid-js/web")) as typeof import("solid-js/web")
    markdownMod = (await server.ssrLoadModule(
      fileURLToPath(new URL("./markdown.tsx", import.meta.url)),
    )) as typeof import("./markdown")
    markedMod = (await server.ssrLoadModule(
      fileURLToPath(new URL("../context/marked.tsx", import.meta.url)),
    )) as typeof import("../context/marked")
    i18nMod = (await server.ssrLoadModule(
      fileURLToPath(new URL("../context/i18n.tsx", import.meta.url)),
    )) as typeof import("../context/i18n")
    fenceMod = (await server.ssrLoadModule(
      fileURLToPath(new URL("../context/markdown-fence.tsx", import.meta.url)),
    )) as typeof import("../context/markdown-fence")
    fenceDom = (await server.ssrLoadModule(
      fileURLToPath(new URL("./markdown-fence.ts", import.meta.url)),
    )) as typeof import("./markdown-fence")
  })

  afterAll(async () => {
    await server?.close()
  })

  function mountMarkdown(options: {
    initialText: string
    streaming?: boolean
    fences?: boolean
    instant?: boolean
    active?: boolean
    cacheKey?: string
    math?: "full" | "defer"
    stage?: import("./markdown").MarkdownStage
    resolveFence?: (language: string) => MarkdownFenceRenderer | undefined
    scheduleIdle?: (cb: () => void) => void
    render?: () => import("solid-js").JSX.Element
  }) {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const [text, setText] = solidJs.createSignal(options.initialText)
    const [streaming, setStreaming] = solidJs.createSignal(options.streaming ?? true)
    const [fences, setFences] = solidJs.createSignal(options.fences ?? !!options.resolveFence)
    const [instant, setInstant] = solidJs.createSignal(options.instant ?? true)
    const [active, setActive] = solidJs.createSignal(options.active ?? true)
    const [stage, setStage] = solidJs.createSignal(options.stage)

    // Run requestIdleCallback promptly in tests so enhancements are deterministic.
    const prevIdle = (window as Window & { requestIdleCallback?: unknown }).requestIdleCallback
    const prevCancelIdle = (window as Window & { cancelIdleCallback?: unknown }).cancelIdleCallback
    ;(window as unknown as Record<string, unknown>).requestIdleCallback =
      options.scheduleIdle ?? ((cb: () => void) => setTimeout(cb, 0))
    ;(window as unknown as Record<string, unknown>).cancelIdleCallback = (id: ReturnType<typeof setTimeout>) =>
      clearTimeout(id)

    const dispose = solidWeb.render(
      () =>
        solidJs.createComponent(i18nMod.I18nProvider, {
          value: { locale: () => "en", t: (key: string) => key },
          get children() {
            return solidJs.createComponent(markedMod.MarkedProvider, {
              get children() {
                return solidJs.createComponent(fenceMod.MarkdownFenceContext.Provider, {
                  value: options.resolveFence ? { resolve: options.resolveFence } : undefined,
                  get children() {
                    return solidJs.createComponent(markdownMod.MarkdownActive.Provider, {
                      value: active,
                      get children() {
                        if (options.render) return options.render()
                        return solidJs.createComponent(markdownMod.Markdown, {
                          get text() {
                            return text()
                          },
                          get streaming() {
                            return streaming()
                          },
                          get fences() {
                            return fences()
                          },
                          get instant() {
                            return instant()
                          },
                          get stage() {
                            return stage()
                          },
                          cacheKey: options.cacheKey ?? "part-test",
                          math: options.math ?? "full",
                        })
                      },
                    })
                  },
                })
              },
            })
          },
        }),
      host,
    )

    const container = () => host.querySelector<HTMLDivElement>('[data-component="markdown"]')!
    const cleanup = () => {
      dispose()
      host.remove()
      ;(window as unknown as Record<string, unknown>).requestIdleCallback = prevIdle
      ;(window as unknown as Record<string, unknown>).cancelIdleCallback = prevCancelIdle
    }
    return {
      host,
      container,
      text,
      setText,
      streaming,
      setStreaming,
      setFences,
      instant,
      setInstant,
      active,
      setActive,
      setStage,
      cleanup,
    }
  }

  const preview = '[data-slot="markdown-fence-preview"]'
  const toggle = '[data-slot="markdown-fence-toggle"]'
  const fence = (code: string, language = "Chart.V1#") => `\`\`\`${language}\n${code}\n\`\`\``

  const fenceLabels = { preview: "Preview", source: "Source", failed: "Failed", retry: "Retry" }
  const copyLabels = { copy: "Copy", copied: "Copied", expand: "Expand", collapse: "Collapse" }

  test.each(["assistant before a tool", "genericagent", "user"])("only completed assistant text opts into previews: %s", async (kind) => {
    const { PART_MAPPING } = (await server.ssrLoadModule(fileURLToPath(new URL("./message-part.tsx", import.meta.url)))) as typeof import("./message-part")
    const { DataProvider } = (await server.ssrLoadModule(fileURLToPath(new URL("../context/data.tsx", import.meta.url)))) as typeof import("../context/data")
    const part: TextPart = {
      type: "text", id: "text", sessionID: "session", messageID: "message",
      text: kind === "genericagent" ? `${fence("one")}\n\n🛠️ shell()\n\nAfter tool` : fence("one"),
    }
    const assistant: AssistantMessage = {
      id: part.messageID, sessionID: part.sessionID, role: "assistant", time: { created: 1 },
      parentID: "user", modelID: "model", providerID: "provider", mode: "build",
      agent: kind === "genericagent" ? "genericagent" : "build", path: { cwd: "/", root: "/" },
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    const user: UserMessage = {
      id: part.messageID, sessionID: part.sessionID, role: "user", time: { created: 1 },
      agent: "build", model: { providerID: "provider", modelID: "model" },
    }
    const parts: Part[] = [part]
    if (kind === "assistant before a tool") parts.push({
      type: "tool", id: "tool", sessionID: part.sessionID, messageID: part.messageID, callID: "call", tool: "bash",
      state: { status: "completed", title: "bash", input: {}, metadata: {}, output: "tool", time: { start: 1, end: 2 } },
    })
    const [message, setMessage] = solidJs.createSignal(kind === "user" ? user : assistant)
    const store = {
      session: [], session_status: {}, session_diff: {}, message: { [part.sessionID]: [message()] },
      part: { [part.messageID]: parts },
    }
    let resolves = 0
    const renderer: MarkdownFenceRenderer = () => () => {}
    const mounted = mountMarkdown({
      initialText: part.text,
      resolveFence: () => {
        resolves++
        return renderer
      },
      render: () => solidJs.createComponent(DataProvider, {
        data: store,
        directory: "/",
        get children() {
          return solidJs.createComponent(PART_MAPPING.text!, {
            part,
            get message() { return message() },
            showAssistantCopyPartID: null,
            hideDetails: true,
            markdownEager: true,
          })
        },
      }),
    })
    try {
      await flush(() => !!mounted.host.querySelector('[data-slot="markdown-copy-button"]'))
      expect(!!mounted.host.querySelector("pre code")).toBe(true)
      if (kind === "genericagent") expect(mounted.host.querySelectorAll('[data-component="markdown"]').length).toBe(2)
      expect(resolves).toBe(0)
      if (kind === "user") return
      setMessage({ ...assistant, time: { created: 1, completed: 2 } })
      await flush(() => !!mounted.host.querySelector(preview))
      expect(!!mounted.host.querySelector(preview)).toBe(true)
    } finally {
      mounted.cleanup()
    }
  })

  function fenceDOM(renderer: MarkdownFenceRenderer) {
    const root = document.createElement("div")
    root.innerHTML = '<div data-component="markdown-code"><pre><code class="language-chart">one</code></pre></div>'
    const wrapper = root.firstElementChild as HTMLElement
    const source = wrapper.querySelector("code")!
    const controller = fenceDom.createMarkdownFences(() => {})
    const candidates = controller.candidates(root, () => renderer)
    return { root, wrapper, source, controller, sync: () => controller.sync(root, candidates, fenceLabels) }
  }

  test.each([
    "<div><div>new</div></div>",
    '<div><span class="katex-display" data-opencode-math-tex="x"><span class="katex">x</span></span></div>',
  ])("morphs a mounted fence to canonical DOM without consuming the preview: %s", (replacement) => {
    const dom = fenceDOM((host) => {
      host.innerHTML = '<div id="preview-child">Preview</div>'
      return () => {}
    })
    try {
      markdownMod.decorateMarkdown(dom.root, copyLabels)
      Object.defineProperty(dom.wrapper.querySelector("pre")!, "scrollHeight", { value: 1000 })
      markdownMod.updateCodeCollapse(dom.root, false, copyLabels)
      expect(dom.wrapper.querySelectorAll("button").length).toBe(2)
      dom.sync()
      const host = dom.root.querySelector(preview)!
      const incoming = document.createElement("div")
      incoming.innerHTML = replacement
      markdownMod.prepareMarkdownDom(incoming)
      const expected = incoming.innerHTML
      markdownMod.reconcileMarkdownDom(dom.root, incoming)
      dom.controller.prune(dom.root)
      expect(dom.root.innerHTML).toBe(expected)
      expect(host.textContent).toBe("Preview")
    } finally {
      dom.controller.clear("test cleanup")
    }
  })

  test("preview descendants with matching IDs are not moved into the Markdown body", () => {
    const dom = fenceDOM((host) => {
      host.innerHTML = '<div id="shared-preview-id">Preview</div>'
      return () => {}
    })
    try {
      dom.sync()
      const host = dom.root.querySelector(preview)!
      const child = host.firstElementChild!
      const incoming = document.createElement("div")
      incoming.innerHTML = `<div data-component="markdown-code">${dom.wrapper.querySelector("pre")!.outerHTML}</div><div id="shared-preview-id">Body</div>`
      markdownMod.reconcileMarkdownDom(dom.root, incoming)
      expect(host.firstElementChild === child).toBe(true)
      expect(child.textContent).toBe("Preview")
      expect(dom.root.lastElementChild?.textContent).toBe("Body")
    } finally {
      dom.controller.clear("test cleanup")
    }
  })

  for (const replacement of ["<div><div>new</div></div>", "$$x^2$$"]) {
    test(`replaces a mounted preview with ${replacement} without reusing its host`, async () => {
      let disposed = 0
      const renderer: MarkdownFenceRenderer = (host) => {
        host.innerHTML = '<div id="preview-child">Preview</div>'
        return () => disposed++
      }
      const mounted = mountMarkdown({
        initialText: fence("one"),
        streaming: false,
        resolveFence: () => renderer,
      })
      try {
        const root = mounted.container()
        await flush(() => !!root.querySelector(preview))
        const host = root.querySelector(preview)!
        expect(host).not.toBeNull()
        const child = host.firstElementChild!
        mounted.setText(replacement)
        await flush(() => disposed === 1)
        expect(disposed).toBe(1)
        const content = root.querySelector(replacement.startsWith("<") ? "div > div" : '[data-slot="markdown-math-viewport"]')
        expect(content).not.toBeNull()
        expect(content).not.toBe(host)
        expect(child.textContent).toBe("Preview")
        if (replacement.startsWith("<")) expect(content?.textContent).toBe("new")
        else expect(content?.querySelector(".katex")).not.toBeNull()
      } finally {
        mounted.cleanup()
      }
    })
  }

  test("non-streaming Markdown still requires explicit fence eligibility, and revoking it disposes the preview", async () => {
    const calls: string[] = []
    const renderer: MarkdownFenceRenderer = () => {
      calls.push("mount")
      return () => calls.push("dispose")
    }
    const mounted = mountMarkdown({
      initialText: fence("one"),
      streaming: false,
      fences: false,
      resolveFence: () => {
        calls.push("resolve")
        return renderer
      },
    })
    const root = mounted.container()
    try {
      await flush(() => !!root.querySelector('[data-slot="markdown-copy-button"]'))
      expect(root.querySelector("pre code")).not.toBeNull()
      expect(calls).toEqual([])
      mounted.setFences(true)
      await flush(() => !!root.querySelector(preview))
      expect(calls).toContain("mount")
      mounted.setFences(false)
      await flush(() => !root.querySelector(preview))
      expect(calls.at(-1)).toBe("dispose")
      expect(!!root.querySelector(toggle)).toBe(false)
    } finally {
      mounted.cleanup()
    }
  })

  test("async fence reports own the toggle and are ignored after disposal", async () => {
    let report: MarkdownFenceReport | undefined
    const dom = fenceDOM((host, _, next) => {
      report = next
      host.textContent = "Renderer status"
      return () => next.recovered()
    })
    try {
      dom.sync()
      const host = dom.root.querySelector<HTMLElement>(preview)!
      const button = dom.root.querySelector<HTMLButtonElement>(toggle)!
      expect(report).toBeDefined()
      await Promise.resolve().then(() => report!.failed())
      expect(host.dataset.view).toBe("source")
      expect(host.hasAttribute("data-error")).toBe(true)
      expect(button.disabled).toBe(true)
      expect(button.getAttribute("aria-pressed")).toBe("false")
      button.dispatchEvent(new MouseEvent("click"))
      expect(host.dataset.view).toBe("source")
      expect(host.textContent).toBe("Renderer status")
      report!.recovered()
      expect(host.dataset.view).toBe("preview")
      expect(host.hasAttribute("data-error")).toBe(false)
      expect(button.disabled).toBe(false)
      expect(button.getAttribute("aria-pressed")).toBe("true")
      report!.failed()
      dom.controller.clear("test")
      expect(host.dataset.view).toBe("source")
      report!.recovered()
      expect(host.dataset.view).toBe("source")
    } finally {
      dom.controller.clear("test cleanup")
    }
  })

  test("keeps collapse state while the preview hides source and remeasures when source is shown", async () => {
    let report: MarkdownFenceReport
    const mounted = mountMarkdown({
      initialText: fence("one"),
      streaming: false,
      resolveFence: () => renderer,
    })
    function renderer(_host: HTMLElement, _input: Parameters<MarkdownFenceRenderer>[1], next: MarkdownFenceReport) {
      report = next
      return () => {}
    }
    try {
      const root = mounted.container()
      await flush(() => !!root.querySelector(preview))
      const host = root.querySelector<HTMLElement>(preview)!
      const pre = root.querySelector("pre")!
      const wrapper = pre.parentElement!
      let height = 1000
      Object.defineProperty(pre, "scrollHeight", { get: () => host.dataset.view === "preview" ? 0 : height })
      const button = root.querySelector<HTMLButtonElement>(toggle)!
      button.click()
      markdownMod.updateCodeCollapse(root, false, copyLabels)
      expect(wrapper.dataset.codeCollapse).toBe("true")
      button.click()
      mounted.setText(`${fence("one")}\n\nUpdated prose`)
      await flush(() => root.querySelector("p")?.textContent === "Updated prose")
      expect(root.querySelector(preview)).toBe(host)
      expect(wrapper.dataset.codeCollapse).toBe("true")
      height = 100
      button.click()
      expect(wrapper.dataset.codeCollapse).toBeUndefined()
      button.click()
      height = 1000
      report!.failed()
      expect(wrapper.dataset.codeCollapse).toBe("true")
    } finally {
      mounted.cleanup()
    }
  })

  test("preserves ordinary HTML with reserved fence slots when previews are disabled", async () => {
    const mounted = mountMarkdown({
      initialText:
        '<div>Keep<span data-slot="markdown-fence-toggle">Old</span></div>\n\n' +
        '<div data-slot="markdown-fence-preview" data-view="source">正文</div>',
      streaming: false,
      fences: false,
    })
    try {
      const root = mounted.container()
      await flush(() => !!root.querySelector('[data-view="source"]'))
      expect(root.querySelector('[data-view="source"]')?.textContent).toBe("正文")
      expect(root.querySelector("span")?.textContent).toBe("Old")
      expect(root.querySelector(`${preview},${toggle}`)).toBeNull()
      mounted.setText("<div>Keep</div>")
      await flush(() => !root.querySelector("span"))
      expect(root.textContent?.trim()).toBe("Keep")
    } finally {
      mounted.cleanup()
    }
  })

  test.each(["text", "language", "element"])("skips stale idle fence candidates after changing %s", (change) => {
    const calls: string[] = []
    const dom = fenceDOM(() => {
      calls.push("mount")
      return () => {}
    })
    try {
      if (change === "text") dom.source.textContent = "two"
      if (change === "language") dom.source.className = "language-other"
      if (change === "element") dom.source.remove()
      dom.sync()
      expect(calls).toEqual([])
      expect(dom.root.querySelector(preview)).toBeNull()
    } finally {
      dom.controller.clear("test cleanup")
    }
  })

  test("does not restore externally changed fence source from the DOM stash", async () => {
    markdownMod.clearMarkdownDomStash()
    const calls: string[] = []
    const renderer: MarkdownFenceRenderer = (_host, { code }) => {
      calls.push(code.trim())
      return () => {}
    }
    const options = {
      initialText: `${fence("original")}\n\n${"prose ".repeat(6000)}`,
      streaming: false,
      instant: false,
      cacheKey: "fence-external-mutation",
      resolveFence: () => renderer,
    }
    let idle: (() => void) | undefined
    try {
      const first = mountMarkdown({ ...options, scheduleIdle: (cb) => (idle = cb) })
      try {
        await flush(() => !!idle && first.container().dataset.markdownRenderedStage === "full")
        const code = first.container().querySelector("pre > code")!
        expect(code.textContent?.trim()).toBe("original")
        code.textContent = "external"
        idle!()
        expect(calls).toEqual([])
        expect(first.container().querySelector(preview)).toBeNull()
      } finally {
        first.cleanup()
      }
      expect(markdownMod.markdownDomStashStats().size).toBe(0)
      const second = mountMarkdown(options)
      try {
        await flush(() => !!second.container().querySelector(preview))
        expect(second.container().querySelector("pre > code")?.textContent?.trim()).toBe("original")
        expect(calls).toEqual(["original"])
      } finally {
        second.cleanup()
      }
    } finally {
      markdownMod.clearMarkdownDomStash()
    }
  })

  test.each(["text", "language", "toggle"])("prunes a mounted fence after an external %s mutation", async (change) => {
    let disposed = 0
    const dom = fenceDOM(() => () => disposed++)
    try {
      dom.sync()
      expect(dom.root.querySelector(preview)).not.toBeNull()
      if (change === "text") dom.source.firstChild!.nodeValue = "two"
      if (change === "language") dom.source.className = "language-other"
      if (change === "toggle") dom.root.append(dom.wrapper.querySelector(toggle)!)
      await flush(() => disposed > 0)
      expect(disposed).toBe(1)
      expect(dom.root.querySelector(preview)).toBeNull()
      expect(dom.root.querySelector(toggle)).toBeNull()
    } finally {
      dom.controller.clear("test cleanup")
    }
  })

  test("code fence previews wait for a completed full render and survive repeated enhancements", async () => {
    const events: string[] = []
    const resolveCalls: string[] = []
    const renderer: MarkdownFenceRenderer = (host, { code }) => {
      events.push(`mount:${code.trim()}`)
      host.textContent = "preview"
      return () => events.push(`dispose:${code.trim()}`)
    }
    const mounted = mountMarkdown({
      initialText: fence("one"),
      stage: "lite",
      math: "defer",
      cacheKey: "fence-phases",
      resolveFence: (language) => {
        resolveCalls.push(language)
        return language === "chart.v1#" ? renderer : undefined
      },
    })
    const host = () => mounted.container().querySelector<HTMLElement>(preview)
    try {
      await flush(() => !!mounted.container().querySelector("pre code"))
      expect(mounted.container().querySelector("pre code")).not.toBeNull()
      expect(resolveCalls).toEqual([])
      expect(host()).toBeNull()

      mounted.setStreaming(false)
      await flush(() => mounted.container().dataset.markdownRenderedStage === "lite")
      expect(mounted.container().dataset.markdownRenderedStage).toBe("lite")
      expect(events).toEqual([])
      mounted.setStage("full")
      await flush(() => !!host())
      const first = host()!
      expect(first.dataset.language).toBe("chart.v1#")
      expect(first.dataset.view).toBe("preview")
      expect(events).toEqual(["mount:one"])
      const button = mounted.container().querySelector<HTMLButtonElement>(toggle)!
      expect(button.getAttribute("aria-pressed")).toBe("true")
      // Visible text is the accessible name; it must not describe both states.
      expect(button.getAttribute("aria-label")).toBeNull()
      expect(button.textContent?.trim()).toBeTruthy()
      expect(button.textContent).not.toContain("/")
      button.click()
      expect(first.dataset.view).toBe("source")
      expect(button.getAttribute("aria-pressed")).toBe("false")

      mounted.setText(`${fence("one")}\n\nSome unrelated prose`)
      await flush(() => mounted.container().querySelector("p")?.textContent === "Some unrelated prose")
      await wait()
      expect(host()).toBe(first)
      expect(first.dataset.view).toBe("source")
      expect(events).toEqual(["mount:one"])

      mounted.setText(fence("two"))
      await flush(() => !!host() && host() !== first)
      expect(events).toEqual(["mount:one", "dispose:one", "mount:two"])

      mounted.setStreaming(true)
      await flush(() => !host())
      expect(events).toEqual(["mount:one", "dispose:one", "mount:two", "dispose:two"])
      expect(host()).toBeNull()
    } finally {
      mounted.cleanup()
    }
  })

  test("code fence registration changes reactively, and clearing content disposes the current renderer", async () => {
    const events: string[] = []
    const renderer =
      (name: string): MarkdownFenceRenderer =>
      () => {
        events.push(`mount:${name}`)
        return () => events.push(`dispose:${name}`)
      }
    const [registered, setRegistered] = solidJs.createSignal<MarkdownFenceRenderer>()
    const mounted = mountMarkdown({
      initialText: fence("one"),
      streaming: false,
      active: false,
      resolveFence: registered,
    })
    try {
      setRegistered(() => renderer("first"))
      await wait()
      expect(events).toEqual([])
      mounted.setActive(true)
      await flush(() => events.length === 1)
      setRegistered(() => renderer("second"))
      await flush(() => events.length === 3)
      setRegistered(undefined)
      await flush(() => events.length === 4)
      expect(mounted.container().querySelector(preview)).toBeNull()
      expect(mounted.container().querySelector(toggle)).toBeNull()
      setRegistered(() => renderer("third"))
      await flush(() => events.length === 5)
      mounted.setText("")
      await flush(() => events.length === 6)
      expect(events).toEqual([
        "mount:first",
        "dispose:first",
        "mount:second",
        "dispose:second",
        "mount:third",
        "dispose:third",
      ])
    } finally {
      mounted.cleanup()
    }
  })

  test("code fence unmount cleans renderer and Solid owner before caching the source DOM", async () => {
    const cacheKey = "fence-stash"
    const events: string[] = []
    let stashSizeAtDispose: number | undefined
    markdownMod.clearMarkdownDomStash()
    const mounted = mountMarkdown({
      initialText: `${fence("one")}\n\n${"Padding to qualify for the DOM stash. ".repeat(3000)}`,
      cacheKey,
      streaming: false,
      resolveFence: () => () => {
        solidJs.onCleanup(() => events.push("solid cleanup"))
        return () => {
          stashSizeAtDispose = markdownMod.markdownDomStashStats().size
          events.push("renderer cleanup")
        }
      },
    })
    let source: Element | null = null
    try {
      await flush(() => !!mounted.container().querySelector(preview))
      expect(mounted.container().querySelector(preview)).not.toBeNull()
      source = mounted.container().querySelector("pre code")
    } finally {
      mounted.cleanup()
    }
    try {
      expect(events).toEqual(["renderer cleanup", "solid cleanup"])
      expect(stashSizeAtDispose).toBe(0)
      expect(markdownMod.markdownDomStashStats().size).toBe(1)
      expect(source?.closest('[data-component="markdown-code"]')?.querySelector(`${preview},${toggle}`)).toBeNull()
    } finally {
      markdownMod.clearMarkdownDomStash()
    }
  })

  test("code fence failures clean up partial mounts and retry; copy always reads the source", async () => {
    const events: string[] = []
    const copied: string[] = []
    const writeText = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText(text: string) {
          copied.push(text)
        },
      },
    })
    let attempt = 0
    const renderer: MarkdownFenceRenderer = (host, { code }) => {
      events.push("mount")
      const unrelatedCode = document.createElement("code")
      unrelatedCode.textContent = "not the fence source"
      host.append(unrelatedCode)
      solidJs.onCleanup(() => events.push("owner cleanup"))
      if (++attempt === 1) throw new Error(code)
      return () => events.push("dispose")
    }
    const mounted = mountMarkdown({ initialText: fence("<one>&"), streaming: false, resolveFence: () => renderer })
    try {
      await flush(() => !!mounted.container().querySelector(preview))
      const host = mounted.container().querySelector<HTMLElement>(preview)!
      expect(host.dataset.view).toBe("source")
      expect(host.querySelector("code")).toBeNull()
      expect(host.querySelector('[role="status"]')?.textContent).toBe("ui.markdownFence.failed")
      expect(events).toEqual(["mount", "owner cleanup"])
      host.querySelector<HTMLButtonElement>('button[data-slot="markdown-fence-retry"]')!.click()
      await flush(() => host.dataset.view === "preview")
      expect(host.dataset.view).toBe("preview")
      expect(events).toEqual(["mount", "owner cleanup", "mount"])
      mounted.container().querySelector<HTMLButtonElement>('[data-slot="markdown-copy-button"]')!.click()
      await flush(() => copied.length > 0)
      expect(copied).toEqual([mounted.container().querySelector("pre > code")!.textContent!])
      expect(copied[0]?.trim()).toBe("<one>&")
      mounted.setText("Only prose remains.")
      await flush(() => events.length === 5)
      expect(events).toEqual(["mount", "owner cleanup", "mount", "dispose", "owner cleanup"])
    } finally {
      mounted.cleanup()
      if (writeText) Object.defineProperty(navigator, "clipboard", writeText)
      else Reflect.deleteProperty(navigator, "clipboard")
    }
  })

  test("oversized and unlabelled fenced code never resolves a renderer", async () => {
    const languages: string[] = []
    const mounted = mountMarkdown({
      initialText: `${fence("x".repeat(100_001))}\n\n${fence("no language", "")}`,
      streaming: false,
      resolveFence: (language) => {
        languages.push(language)
        return () => () => {}
      },
    })
    try {
      await flush(() => !!mounted.container().querySelector('[data-slot="markdown-copy-button"]'))
      expect(mounted.container().querySelectorAll("pre").length).toBe(2)
      expect(languages).toEqual([])
      expect(mounted.container().querySelector(preview)).toBeNull()
    } finally {
      mounted.cleanup()
    }
  })

  function spyDivInnerHtmlWrites() {
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!
    const sizes: number[] = []
    Object.defineProperty(Element.prototype, "innerHTML", {
      configurable: true,
      get: desc.get,
      set(value: string) {
        // Ignore tiny icon SVG renders inside icon divs; track markdown staging/container writes.
        if (this.tagName === "DIV" && !this.hasAttribute("data-icon-name")) {
          sizes.push(String(value).length)
        }
        return desc.set!.call(this, value)
      },
    })
    return {
      sizes,
      restore: () => Object.defineProperty(Element.prototype, "innerHTML", desc),
    }
  }

  test("instant=true fallback establishes committedChunks and preserves 80 stable prefix DOM nodes", async () => {
    const prefix = Array.from({ length: 80 }, (_, i) => `Paragraph ${i} stable content.`).join("\n\n")
    const mounted = mountMarkdown({
      initialText: `${prefix}\n\nTail start`,
      streaming: true,
      instant: true,
      cacheKey: "instant-80",
    })
    try {
      await flush(() => mounted.container().querySelectorAll("p").length === 81)
      const beforeElements = Array.from(mounted.container().children)
      expect(beforeElements).toHaveLength(81)
      // Must not mirror full HTML into container.dataset.html.
      expect(mounted.container().dataset.html).toBeUndefined()

      const spy = spyDivInnerHtmlWrites()
      try {
        mounted.setText(`${prefix}\n\nTail start A`)
        await flush(() => mounted.container().lastElementChild?.textContent === "Tail start A")
        mounted.setText(`${prefix}\n\nTail start AB`)
        await flush(() => mounted.container().lastElementChild?.textContent === "Tail start AB")
      } finally {
        spy.restore()
      }

      const afterElements = Array.from(mounted.container().children)
      expect(afterElements).toHaveLength(81)
      for (let i = 0; i < 80; i++) {
        expect(afterElements[i]).toBe(beforeElements[i])
      }
      // Only tiny innerHTML writes (just the tail paragraph) per update!
      expect(spy.sizes).toHaveLength(2)
      expect(Math.max(...spy.sizes)).toBeLessThan(32)
    } finally {
      mounted.cleanup()
    }
  })

  test("common=0 short/long first paragraph growth and late link-definition arrival rebuild committedChunks without permanent degradation", async () => {
    const mounted = mountMarkdown({
      initialText: "H",
      streaming: true,
      instant: true,
      cacheKey: "common-zero",
    })
    try {
      await flush(() => mounted.container().querySelector("p")?.textContent === "H")

      // Single paragraph grows from short -> long (common === 0 repeatedly).
      const longIntro = `Hello [docs][1] ${"long prose ".repeat(200)}end`
      mounted.setText(longIntro)
      await flush(() => mounted.container().querySelector("p")?.textContent === longIntro)

      // Add second paragraph -> first paragraph DOM node stays identical!
      const p0Before = mounted.container().querySelector("p")!
      mounted.setText(`${longIntro}\n\nMiddle paragraph`)
      await flush(() => mounted.container().querySelectorAll("p").length === 2)
      expect(mounted.container().querySelectorAll("p")[0]).toBe(p0Before)

      // Late link definition arrives -> chunk 0 changes (common === 0) and resolves link.
      mounted.setText(`${longIntro}\n\nMiddle paragraph\n\n[1]: https://example.com`)
      await flush(() => mounted.container().querySelector('a[href="https://example.com"]') !== null)
      const resolvedP0 = mounted.container().querySelectorAll("p")[0]!
      const resolvedP1 = mounted.container().querySelectorAll("p")[1]!

      // Subsequent paragraph after late def reuses committedChunks (common > 0).
      mounted.setText(`${longIntro}\n\nMiddle paragraph\n\n[1]: https://example.com\n\nAfter def`)
      await flush(() => mounted.container().querySelectorAll("p").length === 3)
      expect(mounted.container().querySelectorAll("p")[0]).toBe(resolvedP0)
      expect(mounted.container().querySelectorAll("p")[1]).toBe(resolvedP1)
      expect(mounted.container().querySelectorAll("p")[2]?.textContent).toBe("After def")
    } finally {
      mounted.cleanup()
    }
  })

  test("handles fences, cross-block display math, sanitization, enhancements, and stream end cleanly", async () => {
    const doc1 = [
      "<script>alert(1)</script>",
      "",
      'Safe intro [ext](https://example.com) and [app.ts](packages/app/src/app.ts:10)',
      "",
      "```ts",
      "const a = 1",
      "",
      "const b = 2",
    ].join("\n")

    const mounted = mountMarkdown({
      initialText: doc1,
      streaming: true,
      instant: true,
      cacheKey: "rich-stream",
    })
    try {
      await flush(() => mounted.container().querySelector("pre") !== null)
      expect(mounted.container().querySelector("script")).toBeNull()
      expect(mounted.container().querySelector('a[href="https://example.com"]')?.getAttribute("rel")).toContain(
        "noopener",
      )
      expect(mounted.container().querySelector("a[data-file-link]")).not.toBeNull()

      // Close fence and add multi-line display math with blank line and < comparison.
      const doc2 = `${doc1}\n\`\`\`\n\n$$\n\\begin{aligned}\na &< b \\\\\n\nc &= d\n\\end{aligned}\n$$`
      mounted.setText(doc2)
      await flush(() => mounted.container().querySelector('[data-component="markdown-math"]') !== null)
      const codeWrapper = mounted.container().querySelector('[data-component="markdown-code"]')!
      const mathWrapper = mounted.container().querySelector('[data-component="markdown-math"]')!

      // Append trailing paragraph: code and math wrappers stay identical DOM nodes.
      const doc3 = `${doc2}\n\nFinal note`
      mounted.setText(doc3)
      await flush(() => mounted.container().lastElementChild?.textContent === "Final note")
      expect(mounted.container().querySelector('[data-component="markdown-code"]')).toBe(codeWrapper)
      expect(mounted.container().querySelector('[data-component="markdown-math"]')).toBe(mathWrapper)

      // Mark code block as streaming-collapsed and verify ending stream still clears data-code-streaming & attaches copy buttons.
      ;(codeWrapper as HTMLElement).dataset.codeStreaming = "true"
      mounted.setStreaming(false)
      await flush(
        () =>
          mounted.container().querySelectorAll('[data-slot="markdown-copy-button"]').length >= 2 &&
          !(mounted.container().querySelector('[data-component="markdown-code"]') as HTMLElement)?.dataset.codeStreaming,
        120,
      )
      expect(mounted.container().querySelector("script")).toBeNull()
      expect(
        mounted.container().querySelector('[data-component="markdown-code"] [data-slot="markdown-copy-button"]'),
      ).not.toBeNull()
      expect(
        mounted.container().querySelector('[data-component="markdown-math"] [data-slot="markdown-copy-button"]'),
      ).not.toBeNull()
      expect(
        (mounted.container().querySelector('[data-component="markdown-code"]') as HTMLElement).dataset.codeStreaming,
      ).toBeUndefined()
    } finally {
      mounted.cleanup()
    }
  })

  test("pauses DOM updates while hidden (active=false) and recovers cleanly on foreground return", async () => {
    const mounted = mountMarkdown({
      initialText: "First paragraph\n\nSecond paragraph",
      streaming: true,
      instant: true,
      cacheKey: "bg-fg",
    })
    try {
      await flush(() => mounted.container().querySelectorAll("p").length === 2)
      const p0 = mounted.container().querySelectorAll("p")[0]!

      // Hide tab -> updates must NOT mutate DOM while hidden.
      mounted.setActive(false)
      await wait(15)
      mounted.setText("First paragraph\n\nSecond paragraph\n\nHidden update")
      await wait(30)
      expect(mounted.container().querySelectorAll("p")).toHaveLength(2)
      expect(mounted.container().textContent).not.toContain("Hidden update")

      // Return to foreground while still streaming -> catches up and preserves p0.
      mounted.setActive(true)
      await flush(() => mounted.container().querySelectorAll("p").length === 3)
      expect(mounted.container().querySelectorAll("p")[0]).toBe(p0)
      expect(mounted.container().textContent).toContain("Hidden update")

      // Hide again, finish streaming in background, then return -> full render catches up.
      mounted.setActive(false)
      await wait(15)
      mounted.setText("First paragraph\n\nSecond paragraph\n\nHidden update\n\nCompleted in bg")
      mounted.setStreaming(false)
      await wait(30)
      expect(mounted.container().textContent).not.toContain("Completed in bg")

      mounted.setActive(true)
      await flush(() => mounted.container().textContent?.includes("Completed in bg") ?? false)
      expect(mounted.container().textContent).toContain("Completed in bg")
    } finally {
      mounted.cleanup()
    }
  })

  test("522KB streaming simulation with instant=true keeps tail DOM writes tiny and prefix intact", async () => {
    const block =
      "## Section\n\nParagraph with **bold** text and `code` plus inline math $x < y$. " +
      "Steady technical explanation paragraph to reach realistic message size quickly.\n\n" +
      "```ts\nconst value = 42\n```\n\n"
    const repeats = Math.ceil((522 * 1024) / block.length)
    const base = block.repeat(repeats)
    expect(base.length).toBeGreaterThanOrEqual(522 * 1024)

    const mounted = mountMarkdown({
      initialText: `${base}Tail 0`,
      streaming: true,
      instant: true,
      cacheKey: "sim-522kb",
    })
    try {
      await flush(() => mounted.container().lastElementChild?.textContent === "Tail 0", 160)
      // Let the initial one-time enhancement pass complete before timing incremental tail updates.
      await flush(() => mounted.container().querySelector('[data-slot="markdown-copy-button"]') !== null, 160)
      const firstElement = mounted.container().firstElementChild!
      const totalElements = mounted.container().children.length
      expect(totalElements).toBeGreaterThan(200)

      const spy = spyDivInnerHtmlWrites()
      const started = performance.now()
      try {
        for (let step = 1; step <= 5; step++) {
          mounted.setText(`${base}Tail ${step}`)
          await flush(() => mounted.container().lastElementChild?.textContent === `Tail ${step}`, 80)
        }
      } finally {
        spy.restore()
      }
      const elapsed = performance.now() - started

      expect(mounted.container().firstElementChild).toBe(firstElement)
      expect(mounted.container().children.length).toBe(totalElements)
      expect(spy.sizes).toHaveLength(5)
      // Every innerHTML write on a 522KB stream must only parse the tiny tail chunk!
      expect(Math.max(...spy.sizes)).toBeLessThan(32)
      expect(elapsed).toBeLessThan(300)
    } finally {
      mounted.cleanup()
    }
  })

  test("deferred offscreen math upgrades copy buttons once IntersectionObserver marks it nearby", async () => {
    const origIO = globalThis.IntersectionObserver
    const origRO = globalThis.ResizeObserver
    const origSupports = globalThis.CSS.supports
    let notify!: IntersectionObserverCallback
    const resizeTargets = new Set<Element>()
    let resizeScheduled = false
    globalThis.IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback) {
        notify = cb
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver
    const copySizes = new Map<Element, ResizeObserverCallback>()
    globalThis.ResizeObserver = class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe(el: Element, options?: ResizeObserverOptions) {
        if (options?.box === "border-box") {
          copySizes.set(el, this.cb)
          return
        }
        resizeTargets.add(el)
        if (!resizeScheduled) {
          resizeScheduled = true
          queueMicrotask(() => {
            resizeScheduled = false
            this.cb(
              [...resizeTargets].map(
                (target) => ({ target, contentRect: { width: 400, height: 80 } }) as unknown as ResizeObserverEntry,
              ),
              this as unknown as ResizeObserver,
            )
          })
        }
      }
      unobserve(el: Element) {
        resizeTargets.delete(el)
      }
      disconnect() {
        resizeTargets.clear()
      }
    } as unknown as typeof ResizeObserver
    globalThis.CSS.supports = () => true

    const formulas = Array.from(
      { length: 14 },
      (_, i) => `$$\n\\sum_{k=0}^{${i}} \\frac{a_k^2}{\\sqrt{1 + x_k^2 + y_k^2}}\n$$`,
    ).join("\n\n")
    const padded = `${formulas}\n\n${"Spacer prose paragraph with extra detail. ".repeat(200)}`
    const mounted = mountMarkdown({
      initialText: padded,
      streaming: false,
      instant: false,
      cacheKey: "math-nearby-upgrade",
    })
    try {
      await flush(() => mounted.container().dataset.markdownMathVisibility === "auto", 120)
      const wrappers = Array.from(mounted.container().querySelectorAll<HTMLElement>('[data-component="markdown-math"]'))
      expect(wrappers.length).toBe(14)

      let offscreenReads = 0
      const target = wrappers[0]!
      Object.defineProperty(target, "offsetHeight", {
        configurable: true,
        get() {
          offscreenReads++
          return 220
        },
      })

      // Wait for idle enhancement setup to attach initial top-only buttons WITHOUT reading offsetHeight.
      await flush(() => target.querySelectorAll('[data-slot="markdown-copy-button"]').length === 1, 100)
      expect(offscreenReads).toBe(0)
      expect(
        Array.from(target.querySelectorAll('[data-slot="markdown-copy-button"]')).map((el) =>
          el.getAttribute("data-position"),
        ),
      ).toEqual(["top"])

      // A nearby formula gets its height from layout, without forcing a synchronous read.
      notify(
        [{ target, isIntersecting: true } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
      copySizes.get(target)!([{ target, borderBoxSize: [{ blockSize: 220 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver)
      await flush(() => target.querySelectorAll('[data-slot="markdown-copy-button"]').length === 2, 100)
      expect(offscreenReads).toBe(0)
      expect(
        Array.from(target.querySelectorAll('[data-slot="markdown-copy-button"]')).map((el) =>
          el.getAttribute("data-position"),
        ),
      ).toEqual(["top", "bottom"])
    } finally {
      mounted.cleanup()
      globalThis.IntersectionObserver = origIO
      globalThis.ResizeObserver = origRO
      globalThis.CSS.supports = origSupports
    }
  })

  test("unmounting a large Markdown inside Show/memo (e.g. session revert) does not re-enter cleanNode or break subsequent renders", async () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const [messages, setMessages] = solidJs.createSignal<Array<{ id: string; text: string }>>([
      {
        id: "msg-1",
        text: `Long initial prompt paragraph. ${"Detailed story context sentence. ".repeat(160)}`,
      },
    ])
    const [revertID, setRevertID] = solidJs.createSignal<string | undefined>(undefined)
    const visible = solidJs.createMemo(() => {
      const cut = revertID()
      return cut ? messages().filter((item) => item.id < cut) : messages()
    })
    const stageEvents: Array<{ key: string; stage: string | undefined }> = []

    const dispose = solidWeb.render(
      () =>
        solidJs.createComponent(i18nMod.I18nProvider, {
          value: { locale: () => "en", t: (key: string) => key },
          get children() {
            return solidJs.createComponent(markedMod.MarkedProvider, {
              get children() {
                return solidJs.createComponent(markdownMod.MarkdownActive.Provider, {
                  value: () => true,
                  get children() {
                    return solidJs.createComponent(solidJs.For, {
                      get each() {
                        return visible().map((item) => item.id)
                      },
                      children: (id: string) => {
                        const message = solidJs.createMemo(() => visible().find((item) => item.id === id))
                        return solidJs.createComponent(
                          solidJs.Show as unknown as (props: {
                            when: { id: string; text: string } | undefined
                            children: (value: () => { id: string; text: string }) => import("solid-js").JSX.Element
                          }) => import("solid-js").JSX.Element,
                          {
                            get when() {
                              return message()
                            },
                            children: (value) => {
                            const input = solidJs.createMemo(() => ({
                              text: value().text,
                              cacheKey: `user:${value().id}`,
                            }))
                            return solidJs.createComponent(markdownMod.Markdown, {
                              get text() {
                                return input().text
                              },
                              get cacheKey() {
                                return input().cacheKey
                              },
                              instant: true,
                              onStage: (key, stage) => {
                                stageEvents.push({ key, stage })
                              },
                            })
                          },
                        })
                      },
                    })
                  },
                })
              },
            })
          },
        }),
      host,
    )

    try {
      await flush(() => (host.querySelector('[data-component="markdown"]')?.innerHTML.length ?? 0) > 4096, 120)
      expect(host.querySelectorAll('[data-component="markdown"]').length).toBe(1)

      // Simulate revert removing the only visible message (visible goes 1 -> 0).
      // Verify Markdown's onCleanup never reads reactive props (which can re-enter SolidJS cleanNode).
      expect(() => setRevertID("msg-1")).not.toThrow()
      await flush(() => host.querySelectorAll('[data-component="markdown"]').length === 0, 50)
      expect(host.querySelectorAll('[data-component="markdown"]').length).toBe(0)
      expect(stageEvents.some((e) => e.key === "user:msg-1" && e.stage === undefined)).toBe(true)

      // Simulate sending a follow-up message after revert: timeline must still render subsequent messages.
      setRevertID(undefined)
      setMessages([{ id: "msg-2", text: "Follow-up message after revert" }])
      await flush(
        () => host.querySelector('[data-component="markdown"]')?.textContent?.includes("Follow-up message after revert") ?? false,
        120,
      )
      expect(host.querySelectorAll('[data-component="markdown"]').length).toBe(1)
      expect(host.querySelector('[data-component="markdown"]')?.textContent).toContain("Follow-up message after revert")
    } finally {
      dispose()
      host.remove()
    }
  })

  test("Markdown onCleanup does not read reactive props during unmount (prevents cleanNode re-entry)", async () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const [mounted, setMounted] = solidJs.createSignal(true)
    let unmounting = false
    const propReadsDuringUnmount: string[] = []
    const longText = `Heavy markdown content for DOM stash. ${"Detailed paragraph sentence. ".repeat(180)}`

    const dispose = solidWeb.render(
      () =>
        solidJs.createComponent(i18nMod.I18nProvider, {
          value: { locale: () => "en", t: (key: string) => key },
          get children() {
            return solidJs.createComponent(markedMod.MarkedProvider, {
              get children() {
                return solidJs.createComponent(markdownMod.MarkdownActive.Provider, {
                  value: () => true,
                  get children() {
                    return solidJs.createComponent(
                      solidJs.Show as unknown as (props: {
                        when: boolean
                        children: import("solid-js").JSX.Element
                      }) => import("solid-js").JSX.Element,
                      {
                        get when() {
                          return mounted()
                        },
                      get children() {
                        return solidJs.createComponent(markdownMod.Markdown, {
                          get text() {
                            if (unmounting) propReadsDuringUnmount.push("text")
                            return longText
                          },
                          get cacheKey() {
                            if (unmounting) propReadsDuringUnmount.push("cacheKey")
                            return "unmount-no-reactive-read"
                          },
                          get streaming() {
                            if (unmounting) propReadsDuringUnmount.push("streaming")
                            return false
                          },
                          get plain() {
                            if (unmounting) propReadsDuringUnmount.push("plain")
                            return false
                          },
                          get annotateLines() {
                            if (unmounting) propReadsDuringUnmount.push("annotateLines")
                            return false
                          },
                          get anchorBlocks() {
                            if (unmounting) propReadsDuringUnmount.push("anchorBlocks")
                            return false
                          },
                          get fileLinks() {
                            if (unmounting) propReadsDuringUnmount.push("fileLinks")
                            return true
                          },
                          get onStage() {
                            if (unmounting) propReadsDuringUnmount.push("onStage")
                            return () => {}
                          },
                          instant: true,
                        })
                      },
                    })
                  },
                })
              },
            })
          },
        }),
      host,
    )

    try {
      await flush(() => (host.querySelector('[data-component="markdown"]')?.innerHTML.length ?? 0) > 4096, 120)
      unmounting = true
      setMounted(false)
      expect(propReadsDuringUnmount).toEqual([])
    } finally {
      dispose()
      host.remove()
    }
  })

  test("reuses math-visibility measurements, avoids observing offscreen formulas, and ignores stale offscreen resize shrink", async () => {
    const origIO = globalThis.IntersectionObserver
    const origRO = globalThis.ResizeObserver
    const origSupports = globalThis.CSS.supports
    let notifyIO!: IntersectionObserverCallback
    const visibilityTargets = new Set<Element>()
    const activeCopyObserved = new Set<Element>()
    const copyCallbacks = new Map<Element, ResizeObserverCallback>()
    let visibilityScheduled = false

    globalThis.IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback) {
        notifyIO = cb
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver

    globalThis.ResizeObserver = class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe(el: Element, options?: ResizeObserverOptions) {
        if (options?.box === "border-box") {
          activeCopyObserved.add(el)
          copyCallbacks.set(el, this.cb)
          return
        }
        visibilityTargets.add(el)
        if (!visibilityScheduled) {
          visibilityScheduled = true
          queueMicrotask(() => {
            visibilityScheduled = false
            const targets = [...visibilityTargets]
            this.cb(
              targets.map(
                (target, idx) =>
                  ({
                    target,
                    borderBoxSize: [{ blockSize: idx === 0 ? 240 : 72 }],
                    contentRect: { width: 400, height: idx === 0 ? 228 : 60 },
                  }) as unknown as ResizeObserverEntry,
              ),
              this as unknown as ResizeObserver,
            )
          })
        }
      }
      unobserve(el: Element) {
        visibilityTargets.delete(el)
        activeCopyObserved.delete(el)
      }
      disconnect() {
        visibilityTargets.clear()
        activeCopyObserved.clear()
      }
    } as unknown as typeof ResizeObserver
    globalThis.CSS.supports = () => true

    const formulas = Array.from(
      { length: 14 },
      (_, i) => `$$\n\\sum_{k=0}^{${i}} \\frac{a_k^2}{\\sqrt{1 + x_k^2 + y_k^2}}\n$$`,
    ).join("\n\n")
    const padded = `${formulas}\n\n${"Spacer prose paragraph with extra detail. ".repeat(200)}`
    const mounted = mountMarkdown({
      initialText: padded,
      streaming: false,
      instant: false,
      cacheKey: "math-reuse-measure",
    })
    try {
      await flush(() => mounted.container().dataset.markdownMathVisibility === "auto", 120)
      const wrappers = Array.from(mounted.container().querySelectorAll<HTMLElement>('[data-component="markdown-math"]'))
      expect(wrappers.length).toBe(14)

      let offscreenReads = 0
      for (const wrapper of wrappers) {
        Object.defineProperty(wrapper, "offsetHeight", {
          configurable: true,
          get() {
            offscreenReads++
            return 240
          },
        })
      }

      // Idle enhancement reuses the initial measurement (wrapper 0 = 240px -> top+bottom, wrapper 1 = 72px -> top)
      // without synchronously reading offsetHeight or observing offscreen formulas.
      await flush(() => wrappers[0]!.querySelectorAll('[data-slot="markdown-copy-button"]').length === 2, 100)
      expect(offscreenReads).toBe(0)
      expect(activeCopyObserved.size).toBe(0)
      expect(
        Array.from(wrappers[0]!.querySelectorAll('[data-slot="markdown-copy-button"]')).map((el) =>
          el.getAttribute("data-position"),
        ),
      ).toEqual(["top", "bottom"])
      expect(
        Array.from(wrappers[1]!.querySelectorAll('[data-slot="markdown-copy-button"]')).map((el) =>
          el.getAttribute("data-position"),
        ),
      ).toEqual(["top"])

      const tallBottom = wrappers[0]!.querySelector('[data-slot="markdown-copy-button"][data-position="bottom"]')!
      // Entering nearby starts border-box ResizeObserver only for the nearby formula.
      notifyIO(
        [{ target: wrappers[0]!, isIntersecting: true } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
      expect(activeCopyObserved.has(wrappers[0]!)).toBe(true)
      expect(activeCopyObserved.size).toBe(1)

      // Leaving nearby unobserves the formula and preserves its bottom button.
      notifyIO(
        [{ target: wrappers[0]!, isIntersecting: false } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
      expect(activeCopyObserved.has(wrappers[0]!)).toBe(false)
      expect(wrappers[0]!.querySelector('[data-slot="markdown-copy-button"][data-position="bottom"]')).toBe(tallBottom)

      // A stale offscreen ResizeObserver delivery with 64px intrinsic fallback must be ignored.
      copyCallbacks.get(wrappers[0]!)!(
        [{ target: wrappers[0]!, borderBoxSize: [{ blockSize: 64 }] } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      )
      expect(wrappers[0]!.querySelector('[data-slot="markdown-copy-button"][data-position="bottom"]')).toBe(tallBottom)
    } finally {
      mounted.cleanup()
      globalThis.IntersectionObserver = origIO
      globalThis.ResizeObserver = origRO
      globalThis.CSS.supports = origSupports
    }
  })

  test("streaming math append preserves existing bottom copy buttons without flicker and keeps copy feedback alive", async () => {
    const origRO = globalThis.ResizeObserver
    const origClipboard = navigator.clipboard
    const observeCalls = new Map<Element, number>()
    const copyCallbacks = new Map<Element, ResizeObserverCallback>()

    globalThis.ResizeObserver = class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe(el: Element) {
        observeCalls.set(el, (observeCalls.get(el) ?? 0) + 1)
        copyCallbacks.set(el, this.cb)
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    const copiedTexts: string[] = []
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text)
        },
      },
    })

    const f1 = "$$\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n$$"
    const f2 = "$$\n\\frac{1}{1+x^2}\n$$"
    const mounted = mountMarkdown({
      initialText: f1,
      streaming: true,
      instant: false,
      cacheKey: "stream-math-no-flicker",
    })
    try {
      await flush(() => mounted.container().querySelector('[data-slot="markdown-copy-button"]') !== null, 120)
      const wrapper1 = mounted.container().querySelector<HTMLElement>('[data-component="markdown-math"]')!
      expect(observeCalls.get(wrapper1)).toBe(1)

      // Deliver tall height -> bottom button is created.
      copyCallbacks.get(wrapper1)!(
        [{ target: wrapper1, borderBoxSize: [{ blockSize: 220 }] } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      )
      const bottomBefore = wrapper1.querySelector<HTMLButtonElement>(
        '[data-slot="markdown-copy-button"][data-position="bottom"]',
      )!
      expect(bottomBefore).not.toBeNull()

      // Click copy -> marks buttons copied.
      bottomBefore.click()
      await flush(() => bottomBefore.getAttribute("data-copied") === "true", 60)
      expect(copiedTexts.length).toBe(1)

      // Stream a second display formula -> triggers re-enhancement; wrapper1's bottom button must NOT be removed/recreated
      // and wrapper1 must NOT be re-observed redundantly.
      mounted.setText(`${f1}\n\n${f2}`)
      await flush(
        () => mounted.container().querySelectorAll('[data-component="markdown-math"] [data-slot="markdown-copy-button"]').length >= 3,
        120,
      )
      const wrappers = Array.from(mounted.container().querySelectorAll<HTMLElement>('[data-component="markdown-math"]'))
      expect(wrappers.length).toBe(2)
      expect(wrappers[0]).toBe(wrapper1)
      expect(wrapper1.querySelector('[data-slot="markdown-copy-button"][data-position="bottom"]')).toBe(bottomBefore)
      expect(observeCalls.get(wrapper1)).toBe(1)
      expect(observeCalls.get(wrappers[1]!)).toBe(1)
    } finally {
      mounted.cleanup()
      globalThis.ResizeObserver = origRO
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: origClipboard })
    }
  })

  test("sectioned DOM stash remount clears stale middle nearby flags, preserves tall bottom button, and handles clicks immediately", async () => {
    const origIO = globalThis.IntersectionObserver
    const origRO = globalThis.ResizeObserver
    const origSupports = globalThis.CSS.supports
    const origClipboard = navigator.clipboard
    const ioCallbacks: IntersectionObserverCallback[] = []
    const mathObserved = new Set<Element>()
    const mathCallbacks = new Map<Element, ResizeObserverCallback>()

    globalThis.IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback) {
        ioCallbacks.push(cb)
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver

    globalThis.ResizeObserver = class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe(el: Element) {
        if (el.getAttribute("data-component") === "markdown-math") {
          mathObserved.add(el)
          mathCallbacks.set(el, this.cb)
        }
      }
      unobserve(el: Element) {
        mathObserved.delete(el)
      }
      disconnect() {
        mathObserved.clear()
      }
    } as unknown as typeof ResizeObserver
    globalThis.CSS.supports = () => true

    const copiedTexts: string[] = []
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text)
        },
      },
    })

    const blocks = Array.from({ length: 48 }, (_, i) =>
      i % 6 === 0
        ? `## Heading ${i}`
        : i % 3 === 0
          ? `$$\n\\sum_{k=0}^{${i}} \\frac{a_k^2}{\\sqrt{1 + x_k^2}}\n$$`
          : `Paragraph ${i} ${"detailed prose explanation for section sizing. ".repeat(35)}`,
    ).join("\n\n")

    markdownMod.clearMarkdownDomStash()
    const mount1 = mountMarkdown({
      initialText: blocks,
      streaming: false,
      instant: false,
      cacheKey: "sectioned-stash-remount",
    })
    let stashedBottom: HTMLButtonElement | null = null
    try {
      await flush(() => mount1.container().dataset.markdownSectioned === "true", 150)
      await flush(() => mount1.container().querySelector('[data-slot="markdown-copy-button"]') !== null, 120)

      const sections1 = Array.from(mount1.container().querySelectorAll<HTMLElement>(':scope > [data-slot="markdown-section"]'))
      expect(sections1.length).toBeGreaterThanOrEqual(3)
      const middle1 = sections1[1]!
      const middleMath1 = middle1.querySelector<HTMLElement>('[data-component="markdown-math"]')!
      expect(middle1.hasAttribute("data-section-nearby")).toBe(false)
      // Offscreen middle section's math must NOT be observed before entering nearby.
      expect(mathObserved.has(middleMath1)).toBe(false)

      // Scroll middle section into nearby -> observes its math -> delivers tall height -> adds bottom button.
      ioCallbacks.at(-1)!(
        [{ target: middle1, isIntersecting: true } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
      expect(middle1.hasAttribute("data-section-nearby")).toBe(true)
      expect(mathObserved.has(middleMath1)).toBe(true)
      mathCallbacks.get(middleMath1)!(
        [{ target: middleMath1, borderBoxSize: [{ blockSize: 220 }] } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      )
      stashedBottom = middleMath1.querySelector<HTMLButtonElement>(
        '[data-slot="markdown-copy-button"][data-position="bottom"]',
      )
      expect(stashedBottom).not.toBeNull()
    } finally {
      mount1.cleanup()
    }

    expect(markdownMod.markdownDomStashStats().size).toBe(1)

    // Remount from DOM stash.
    const mount2 = mountMarkdown({
      initialText: blocks,
      streaming: false,
      instant: false,
      cacheKey: "sectioned-stash-remount",
    })
    try {
      await flush(() => mount2.container().dataset.markdownSectioned === "true", 120)
      const sections2 = Array.from(mount2.container().querySelectorAll<HTMLElement>(':scope > [data-slot="markdown-section"]'))
      // Middle section must NOT carry stale data-section-nearby from the previous mount!
      expect(sections2[0]!.hasAttribute("data-section-nearby")).toBe(true)
      expect(sections2[1]!.hasAttribute("data-section-nearby")).toBe(false)
      expect(sections2[sections2.length - 1]!.hasAttribute("data-section-nearby")).toBe(true)

      const middleMath2 = sections2[1]!.querySelector<HTMLElement>('[data-component="markdown-math"]')!
      // Stashed bottom button is immediately clickable before idle enhancement even completes.
      const restoredBottom = middleMath2.querySelector<HTMLButtonElement>(
        '[data-slot="markdown-copy-button"][data-position="bottom"]',
      )!
      expect(restoredBottom).toBe(stashedBottom!)
      restoredBottom.click()
      await flush(() => copiedTexts.length === 1, 60)
      expect(copiedTexts.length).toBe(1)

      // After idle enhancement runs on the remounted DOM, the stashed bottom button is still preserved (no strip/re-add).
      await flush(() => mount2.container().dataset.copyLabel !== undefined, 100)
      expect(
        middleMath2.querySelector('[data-slot="markdown-copy-button"][data-position="bottom"]'),
      ).toBe(stashedBottom)
      expect(mathObserved.has(middleMath2)).toBe(false)
    } finally {
      mount2.cleanup()
      markdownMod.clearMarkdownDomStash()
      globalThis.IntersectionObserver = origIO
      globalThis.ResizeObserver = origRO
      globalThis.CSS.supports = origSupports
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: origClipboard })
    }
  })

  test("falls back cleanly when IntersectionObserver and ResizeObserver are unavailable", async () => {
    const origIO = globalThis.IntersectionObserver
    const origRO = globalThis.ResizeObserver
    ;(globalThis as unknown as Record<string, unknown>).IntersectionObserver = undefined
    ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = undefined

    const mounted = mountMarkdown({
      initialText: "Intro paragraph\n\n$$\nx^2 + y^2 = z^2\n$$",
      streaming: false,
      instant: false,
      math: "defer",
      cacheKey: "non-browser-fallback",
    })
    try {
      await flush(() => mounted.container().querySelector('[data-component="markdown-math"]') !== null, 120)
      await flush(() => mounted.container().querySelector('[data-slot="markdown-copy-button"]') !== null, 120)
      expect(mounted.container().dataset.markdownRenderedStage).toBe("full")
      expect(mounted.container().querySelector('[data-slot="markdown-copy-button"]')).not.toBeNull()
    } finally {
      mounted.cleanup()
      globalThis.IntersectionObserver = origIO
      globalThis.ResizeObserver = origRO
    }
  })

  test("instant=true raw loading fallback does not prematurely mark data-markdown-rendered-stage or pollute DOM stash", async () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    markdownMod.clearMarkdownDomStash()

    let resolveParse!: (html: string) => void
    const pendingParse = new Promise<string>((resolve) => {
      resolveParse = resolve
    })
    const longText = `Initial raw fallback text. ${"Long sentence for stash threshold. ".repeat(1400)}`
    const dispose = solidWeb.render(
      () =>
        solidJs.createComponent(i18nMod.I18nProvider, {
          value: { locale: () => "en", t: (key: string) => key },
          get children() {
            return solidJs.createComponent(markedMod.MarkedProvider, {
              nativeParser: () => pendingParse,
              get children() {
                return solidJs.createComponent(markdownMod.MarkdownActive.Provider, {
                  value: () => true,
                  get children() {
                    return solidJs.createComponent(markdownMod.Markdown, {
                      text: longText,
                      cacheKey: "instant-loading-no-stash",
                      instant: true,
                      streaming: false,
                      math: "full",
                    })
                  },
                })
              },
            })
          },
        }),
      host,
    )

    try {
      await flush(() => (host.querySelector('[data-component="markdown"]')?.innerHTML.length ?? 0) > 4096, 80)
      const el = host.querySelector<HTMLDivElement>('[data-component="markdown"]')!
      expect(el.dataset.markdownFallback).toBe("true")
      expect(el.dataset.markdownRenderedStage).toBeUndefined()

      // Unmounting while still loading raw fallback must not pollute the DOM stash.
      dispose()
      expect(markdownMod.markdownDomStashStats().size).toBe(0)
    } finally {
      resolveParse("<p>done</p>")
      host.remove()
      markdownMod.clearMarkdownDomStash()
    }
  })

  test("in-flight clipboard click resolving after unmount does not mutate detached buttons", async () => {
    const origClipboard = navigator.clipboard
    let resolveCopy!: () => void
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () =>
          new Promise<void>((resolve) => {
            resolveCopy = resolve
          }),
      },
    })

    const mounted = mountMarkdown({
      initialText: "```ts\nconst x = 1\n```",
      streaming: false,
      instant: false,
      cacheKey: "async-copy-unmount",
    })
    let button!: HTMLButtonElement
    try {
      await flush(() => mounted.container().querySelector('[data-slot="markdown-copy-button"]') !== null, 120)
      button = mounted.container().querySelector<HTMLButtonElement>('[data-slot="markdown-copy-button"]')!
      button.click()
      // Unmount while clipboard.writeText is still pending.
      mounted.cleanup()
      resolveCopy()
      await wait(20)
      expect(button.getAttribute("data-copied")).toBeNull()
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: origClipboard })
    }
  })
})
