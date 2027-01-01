import { strict as assert } from "node:assert"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { CdpClient, listTargets, withCdp } from "./cdp"

// Run against OPENCODE_TEST_ONBOARDING=1 bun run dev:desktop --inspect=9230 on macOS.
const log = (message: string) => console.log(`[activity-island-permission-test] ${message}`)
const wait = async (label: string, check: () => Promise<boolean>) => {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await check()) return
    await Bun.sleep(100)
  }
  throw new Error(`Timed out: ${label}`)
}

const [mainTarget] = await listTargets("http://127.0.0.1:9230")
const main = await CdpClient.connect(mainTarget.webSocketDebuggerUrl)
const directory = await realpath(await mkdtemp(join(tmpdir(), "vertex-island-permission-")))
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const body = (await request.json()) as { stream?: boolean; messages: { role: string; content: unknown }[] }
    const last = body.messages.at(-1)
    const match = JSON.stringify(last?.content ?? "").match(/ISLAND_QA_([12])/)
    const call = last?.role === "user" && match
    const content = "ISLAND_PERMISSION_QA_DONE"
    if (!body.stream) return Response.json({ choices: [{ message: { role: "assistant", content } }] })
    const chunk = (delta: object, finish_reason: string | null = null) =>
      `data: ${JSON.stringify({ id: "island-qa", object: "chat.completion.chunk", model: "test", choices: [{ index: 0, delta, finish_reason }] })}\n\n`
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: `island-qa-${match[1]}`,
              type: "function",
              function: {
                name: "bash",
                arguments: JSON.stringify({
                  command: `printf ISLAND_QA_${match[1]}`,
                  description: "Permission regression check",
                }),
              },
            },
          ],
        }
      : { content }
    return new Response(
      chunk({ role: "assistant" }) + chunk(delta) + chunk({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n",
      {
        headers: { "Content-Type": "text/event-stream" },
      },
    )
  },
})

try {
  assert.equal(
    await main.evaluate(`process.mainModule.require("electron").app.getAppPath()`),
    resolve(import.meta.dir, ".."),
  )
  assert.match(
    await main.evaluate<string>(`process.mainModule.require("electron").app.getPath("userData")`),
    /opencode-onboarding-/,
  )
  await Bun.write(
    join(directory, "opencode.json"),
    JSON.stringify({
      model: "island-qa/test",
      small_model: "island-qa/test",
      formatter: false,
      lsp: false,
      permission: { "*": "allow", bash: "ask" },
      provider: {
        "island-qa": {
          npm: "@ai-sdk/openai-compatible",
          name: "Island QA",
          env: [],
          options: { apiKey: "loopback-only", baseURL: `http://127.0.0.1:${model.port}/v1` },
          models: { test: { name: "Island QA", limit: { context: 100000, output: 10000 } } },
        },
      },
    }),
  )

  await withCdp(async (cdp, target) => {
    const connection = await cdp.evaluate<{ url: string; username: string; password: string }>(
      "window.api.awaitInitialization(() => {})",
    )
    await wait("renderer ready", () =>
      cdp.evaluate(`Boolean(document.querySelector('[data-component="session-tabs-bar"]'))`),
    )
    const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
      const response = await fetch(connection.url + path, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}`,
          "Content-Type": "application/json",
          "x-opencode-directory": encodeURIComponent(directory),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      assert.ok(response.ok, `${method} ${path}: ${response.status} ${response.ok ? "" : await response.text()}`)
      return (response.status === 204 ? undefined : await response.json()) as T
    }
    const { id } = await api<{ id: string }>("/session", "POST", { title: "Island Permission QA" })
    const route = `/${Buffer.from(directory).toString("base64url")}/session/${id}`
    const appWindow = `process.mainModule.require("electron").BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith(${JSON.stringify(new URL(target.url).origin + "/")}))`
    const navigate = (path: string) =>
      main.evaluate(`${appWindow}.webContents.send("notification-click", ${JSON.stringify(path)})`)
    const capsule = `[data-component="session-tab-permission-capsule"][data-session-id="${id}"]`
    await cdp.evaluate(`(() => {
      const capture = window.__islandPermissionCapture = { errors: [], controller: new AbortController() };
      for (const type of ["error", "unhandledrejection"]) window.addEventListener(type, event => {
        capture.errors.push(String(event.reason ?? event.error ?? event.message));
      }, { signal: capture.controller.signal });
    })()`)
    const checkRenderer = async () =>
      assert.deepEqual(
        (await cdp.evaluate<string[]>("window.__islandPermissionCapture.errors")).filter((error) =>
          /stale (read|value)|reading 'permission'/i.test(error),
        ),
        [],
      )

    try {
      await api("/provider")
      await navigate(route)
      await wait("session tab", () =>
        cdp.evaluate(`Boolean(document.querySelector('[data-component="session-tab"][data-session-id="${id}"]'))`),
      )
      for (const turn of [1, 2]) {
        const marker = `ISLAND_QA_${turn}`
        await main.evaluate(`${appWindow}.minimize()`)
        await wait("main window unfocused", () => main.evaluate(`!${appWindow}.isFocused()`))
        await api(`/session/${id}/prompt_async`, "POST", {
          agent: "build",
          model: { providerID: "island-qa", modelID: "test" },
          parts: [{ type: "text", text: marker }],
        })
        log(`sent turn ${turn} session=${id}`)
        const pending = () => api<{ id: string; sessionID: string }[]>("/permission")
        await wait("sidecar permission", async () => (await pending()).some((item) => item.sessionID === id))
        await wait("tab capsule opens", () =>
          cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(capsule)}))`),
        )
        const isIsland = (item: { url: string; title: string }) =>
          item.url.includes("activity-island.html") || item.title === "Vertex Activity Island"
        await wait("activity island popup", async () => (await listTargets()).some(isIsland))
        const popup = (await listTargets()).find(isIsland)!
        const island = await CdpClient.connect(popup.webSocketDebuggerUrl)
        try {
          await wait("activity island action", () =>
            island.evaluate(
              `(() => {
                document.querySelector('.island[data-attention="true"][data-expanded="false"] .capsule')?.click();
                return Boolean(document.querySelector('.card-code')?.textContent.includes(${JSON.stringify(marker)}) && document.querySelector('.act-once:enabled'));
              })()`,
            ),
          )
          await island.evaluate(`document.querySelector('.act-once').click()`)
        } finally {
          island.close()
        }
        log(`clicked Allow Once turn=${turn}`)
        await wait("tab capsule closes", async () => {
          await checkRenderer()
          return cdp.evaluate(`!document.querySelector(${JSON.stringify(capsule)})`)
        })
        assert.ok(!(await pending()).some((item) => item.sessionID === id))
        await wait("assistant completed with expected tool output", async () => {
          const messages = await api<{ parts: { tool?: string; text?: string; state?: { output?: string } }[] }[]>(
            `/session/${id}/message`,
          )
          const parts = messages.flatMap((message) => message.parts)
          return (
            parts.some((part) => part.tool === "bash" && part.state?.output?.includes(marker)) &&
            parts.filter((part) => part.text === "ISLAND_PERMISSION_QA_DONE").length === turn
          )
        })
        log(`verified sidecar result and tab capsule removal turn=${turn}`)
      }
      await checkRenderer()
    } finally {
      await cdp
        .evaluate(
          `(() => {
        window.__islandPermissionCapture?.controller.abort();
        delete window.__islandPermissionCapture;
      })()`,
        )
        .catch(() => undefined)
      await api(`/session/${id}/abort`, "POST").catch(() => undefined)
      await navigate("/")
      await api(`/session/${id}`, "DELETE")
    }
  })
} finally {
  main.close()
  model.stop(true)
  await rm(directory, { recursive: true, force: true })
}
