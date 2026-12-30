import fs from "node:fs"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer } from "vite"
import solid from "vite-plugin-solid"
import type { StatusItemEntry } from "@/extensions/status-items"

let server: Awaited<ReturnType<typeof createServer>>
let renderView: (items: StatusItemEntry[], groupLabel?: string) => string

beforeAll(async () => {
  server = await createServer({
    configFile: false,
    plugins: [solid({ solid: { generate: "ssr" } })],
    resolve: { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) } },
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  })
  const mod = await server.ssrLoadModule(fileURLToPath(new URL("./titlebar-status-items.tsx", import.meta.url)))
  const { renderToString } = await server.ssrLoadModule("solid-js/web")
  renderView = (items, groupLabel = "Extension status items") =>
    renderToString(() =>
      mod.ExtensionStatusItemsView({
        items: () => items,
        groupLabel: () => groupLabel,
        trigger: () => {},
      }),
    )
})

afterAll(async () => {
  await server?.close()
})

describe("TitlebarStatusItems", () => {
  test("renders nothing when there are no visible status items", () => {
    expect(renderView([])).toBe("")
  })

  test("renders tone dots with existing design variables, omits dot for neutral, and enforces truncation and responsive hiding", () => {
    const html = renderView([
      {
        key: "ext.a/neutral",
        extensionID: "ext.a",
        extensionName: "A",
        id: "neutral",
        title: "Neutral status",
        order: 0,
        text: "Idle",
        tone: "neutral",
      },
      {
        key: "ext.a/info",
        extensionID: "ext.a",
        extensionName: "A",
        id: "info",
        title: "Info status",
        commandID: "ext.a.open",
        order: 1,
        text: "Starting",
        tooltip: "a.wls: Starting\nb.wls: Ready",
        tone: "info",
      },
      {
        key: "ext.a/success",
        extensionID: "ext.a",
        extensionName: "A",
        id: "success",
        title: "Success status",
        order: 2,
        text: "WLS 2",
        tone: "success",
      },
      {
        key: "ext.a/warning",
        extensionID: "ext.a",
        extensionName: "A",
        id: "warning",
        title: "Warning status",
        order: 3,
        text: "Running",
        tone: "warning",
      },
      {
        key: "ext.a/error",
        extensionID: "ext.a",
        extensionName: "A",
        id: "error",
        title: "Error status",
        order: 4,
        text: "Failed",
        tone: "error",
      },
    ])

    // Responsive container hides on narrow viewports so SessionTabsBar stays uncrowded.
    expect(html).toContain('data-component="extension-status-items"')
    expect(html).toContain("hidden lg:flex")
    expect(html).toContain('aria-label="Extension status items"')

    // Neutral item has no tone dot; the four semantic tones map to existing icon color tokens.
    expect(html).not.toContain('data-slot="extension-status-dot" data-tone="neutral"')
    expect(html).toContain('data-tone="info"')
    expect(html).toContain("bg-icon-info-base")
    expect(html).toContain("bg-icon-success-base")
    expect(html).toContain("bg-icon-warning-base")
    expect(html).toContain("bg-icon-critical-base")

    // Max width 160px and text truncation.
    expect(html).toContain("max-w-[160px]")
    expect(html).toContain("truncate")

    // Clickable item has data-clickable="true" without disabled; non-clickable item is disabled.
    expect(html).toContain('data-status-item-id="info" data-tone="info" data-clickable="true"')
    expect(html).toContain('disabled data-slot="extension-status-item" data-extension-id="ext.a" data-status-item-id="neutral"')
  })

  test("escapes HTML in status text and mounts before opencode-titlebar-right in titlebar.tsx", () => {
    const html = renderView([
      {
        key: "ext.x/xss",
        extensionID: "ext.x",
        extensionName: "X",
        id: "xss",
        title: "XSS check",
        order: 0,
        text: "<b>bold</b>",
        tooltip: "<script>alert(1)</script>\nline2",
        tone: "neutral",
      },
    ])
    expect(html).not.toContain("<b>bold</b>")
    expect(html).toContain("&lt;b>bold&lt;/b>")
    const container = document.createElement("div")
    container.innerHTML = html
    expect(container.querySelector("b")).toBeNull()
    expect(container.querySelector('[data-slot="extension-status-text"]')?.textContent).toBe("<b>bold</b>")

    const titlebarSource = fs.readFileSync(new URL("./titlebar.tsx", import.meta.url), "utf8")
    const statusIndex = titlebarSource.indexOf("<TitlebarStatusItems")
    const rightIndex = titlebarSource.indexOf('id="opencode-titlebar-right"')
    expect(statusIndex).toBeGreaterThan(-1)
    expect(rightIndex).toBeGreaterThan(statusIndex)

    const statusComponentSource = fs.readFileSync(new URL("./titlebar-status-items.tsx", import.meta.url), "utf8")
    expect(statusComponentSource).toContain("whitespace-pre-line")
  })
})
