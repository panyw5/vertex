import { afterEach, beforeEach, expect, test } from "bun:test"
import path from "node:path"
import { mkdtemp, rm } from "node:fs/promises"
import {
  createOpencodeClient,
  type ExtensionAnswerActionContribution,
  type ExtensionCodeFenceContribution,
  type ExtensionCompletionContribution,
  type ExtensionComposerActionContribution,
  type ExtensionMenuContribution,
  type ExtensionStatusItemContribution,
} from "@opencode-ai/sdk/v2"
import { Context } from "effect"
import { ExtensionRegistry } from "../../src/extension/registry"
import { ExtensionRuntime } from "../../src/extension/runtime"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { extensionPackage } from "../extension/fixture"

const previous = process.env.OPENCODE_EXTENSION_REGISTRY_FILE
let registry = ""
const context = Context.empty() as Context.Context<unknown>

function request(url: string, method = "GET") {
  return HttpApiApp.webHandler().handler(new Request(`http://localhost${url}`, { method }), context)
}

beforeEach(async () => {
  registry = path.join(await mkdtemp(path.join(process.env.TMPDIR ?? "/tmp", "oc-ext-retry-")), "registry.json")
  process.env.OPENCODE_EXTENSION_REGISTRY_FILE = registry
})

afterEach(async () => {
  await disposeAllInstances()
  await ExtensionRuntime.testing.reset()
  if (previous === undefined) delete process.env.OPENCODE_EXTENSION_REGISTRY_FILE
  else process.env.OPENCODE_EXTENSION_REGISTRY_FILE = previous
  await rm(path.dirname(registry), { recursive: true, force: true })
})

test("runtime errors remain visible without disabling healthy web contributions", async () => {
  await using tmp = await tmpdir()
  const root = await extensionPackage(tmp.path, {
    serverEntry: "dist/server.js",
    // T5.8: undeclared defaults to process; these assertions are inline-backend errors.
    isolation: "inline",
  })
  await Bun.write(
    path.join(root, "dist/server.js"),
    'export default { activate() { throw new Error("broken activation") } }',
  )
  const item = await ExtensionRegistry.link(root)
  const detailURL = `/global/extension/${item.id}`
  const idle = await request(detailURL)
  expect((await idle.json()).server).toEqual({
    hasService: false,
    hasInstanceHooks: false,
    runtime: "idle",
    needsRestart: false,
  })
  await ExtensionRuntime.rpc({ id: item.id, method: "ping" }).catch(() => undefined)
  const failed = await request(detailURL)
  const info = await failed.json()
  expect(info.state).toBe("ready")
  expect(info.web).toBeDefined()
  expect(info.server.runtime).toBe("error")
  expect(info.server.error).toContain("broken activation")
  expect(info.server.needsRestart).toBe(false)
})

test("retry clears a sticky error and invalidates hook caches", async () => {
  await using tmp = await tmpdir()
  const root = await extensionPackage(tmp.path, { serverEntry: "dist/server.js", isolation: "inline" })
  await Bun.write(path.join(root, "dist/server.js"), 'export default { activate() { throw new Error("retry me") } }')
  const item = await ExtensionRegistry.link(root)
  await ExtensionRuntime.rpc({ id: item.id, method: "ping" }).catch(() => undefined)
  let invalidations = 0
  const unregister = ExtensionRuntime.registerCacheInvalidator("plugin", async () => {
    invalidations++
  })
  try {
    const retried = await request(`/global/extension/${item.id}/retry`, "POST")
    expect(retried.status).toBe(200)
    expect((await retried.json()).server.runtime).toBe("idle")
    expect(invalidations).toBeGreaterThan(0)
  } finally {
    unregister()
  }
})

test("generated SDK invokes the retry endpoint and preserves runtime metadata", async () => {
  await using tmp = await tmpdir()
  const root = await extensionPackage(tmp.path)
  const item = await ExtensionRegistry.link(root)
  const client = createOpencodeClient({
    baseUrl: "http://localhost",
    fetch: (input, init) =>
      HttpApiApp.webHandler().handler(input instanceof Request ? input : new Request(input, init), context),
  })
  const result = await client.extension.retry({ id: item.id })
  expect(result.error).toBeUndefined()
  expect(result.data?.id).toBe(item.id)
  expect(result.data?.server).toMatchObject({ runtime: "idle", needsRestart: false })
})

test("extension list and detail transmit optional actions and code fences through the SDK", async () => {
  await using tmp = await tmpdir()
  const answerActions: ExtensionAnswerActionContribution[] = [
    { id: "extract-formulas", title: "提取公式", icon: "unknown-icon" },
    { id: "copy-formulas", title: "复制公式" },
  ]
  const composerActions: ExtensionComposerActionContribution[] = [
    { id: "insert-formula", title: "插入公式", icon: "unknown-icon" },
    { id: "format-draft", title: "格式化草稿" },
  ]
  const codeFences: ExtensionCodeFenceContribution[] = [
    { id: "chart", title: "图表预览", languages: ["chart", "chart.json"] },
    { id: "graph", title: "关系图", languages: ["graph"] },
  ]
  const current = await extensionPackage(tmp.path, {
    id: "test.formulas",
    activation: [],
    answerActions,
    composerActions,
    codeFences,
  })
  const legacy = await extensionPackage(tmp.path, { id: "test.legacy" })
  await ExtensionRegistry.link(current)
  await ExtensionRegistry.link(legacy)

  const client = createOpencodeClient({
    baseUrl: "http://localhost",
    fetch: (input, init) =>
      HttpApiApp.webHandler().handler(input instanceof Request ? input : new Request(input, init), context),
  })
  const list = await client.extension.list(undefined, { throwOnError: true })
  const contributes = list.data?.find((item) => item.id === "test.formulas")?.contributes
  expect(contributes?.answerActions).toEqual(answerActions)
  expect(contributes?.composerActions).toEqual(composerActions)
  expect(contributes?.codeFences).toEqual(codeFences)
  const old = list.data?.find((item) => item.id === "test.legacy")
  expect(old).toBeDefined()
  expect(old?.contributes).not.toHaveProperty("answerActions")
  expect(old?.contributes).not.toHaveProperty("composerActions")
  expect(old?.contributes).not.toHaveProperty("codeFences")

  const detail = await client.extension.get({ id: "test.formulas" }, { throwOnError: true })
  expect(detail.data?.contributes.answerActions).toEqual(answerActions)
  expect(detail.data?.contributes.composerActions).toEqual(composerActions)
  expect(detail.data?.contributes.codeFences).toEqual(codeFences)

  const oldDetail = await client.extension.get({ id: "test.legacy" }, { throwOnError: true })
  expect(oldDetail.data?.contributes).toBeDefined()
  expect(oldDetail.data?.contributes).not.toHaveProperty("codeFences")
})

test("one extension transmits actions, code fences and completions together through the SDK", async () => {
  await using tmp = await tmpdir()
  const answerActions: ExtensionAnswerActionContribution[] = [{ id: "formula", title: "提取公式" }]
  const composerActions: ExtensionComposerActionContribution[] = [{ id: "formula", title: "插入公式" }]
  const codeFences: ExtensionCodeFenceContribution[] = [{ id: "formula", title: "公式预览", languages: ["latex"] }]
  const completions: ExtensionCompletionContribution[] = [{ id: "formula", title: "LaTeX" }]
  const root = await extensionPackage(tmp.path, {
    id: "test.all-points",
    activation: ["onCompletion:formula"],
    fileViewers: null,
    answerActions,
    composerActions,
    codeFences,
    completions,
  })
  await ExtensionRegistry.link(root)

  const client = createOpencodeClient({
    baseUrl: "http://localhost",
    fetch: (input, init) =>
      HttpApiApp.webHandler().handler(input instanceof Request ? input : new Request(input, init), context),
  })
  const expected = { answerActions, composerActions, codeFences, completions }
  const list = await client.extension.list(undefined, { throwOnError: true })
  expect(list.data?.find((item) => item.id === "test.all-points")?.contributes).toEqual(expected)
  const detail = await client.extension.get({ id: "test.all-points" }, { throwOnError: true })
  expect(detail.data?.contributes).toEqual(expected)
  expect(detail.data?.activation).toEqual(["onCompletion:formula"])
})

test("extension list and detail transmit menus verbatim beside the other UI contributions", async () => {
  await using tmp = await tmpdir()
  const answerActions: ExtensionAnswerActionContribution[] = [{ id: "formula", title: "提取公式" }]
  const composerActions: ExtensionComposerActionContribution[] = [{ id: "formula", title: "插入公式" }]
  const codeFences: ExtensionCodeFenceContribution[] = [{ id: "formula", title: "公式预览", languages: ["latex"] }]
  const completions: ExtensionCompletionContribution[] = [{ id: "formula", title: "LaTeX" }]
  // Unknown targets stay in contributes verbatim; the host filters them and
  // reports the stable warning code.
  const menus: ExtensionMenuContribution[] = [
    { id: "formula", title: "复制相对路径", icon: "copy", targets: ["file"] },
    { id: "share", title: "分享", targets: ["session", "terminal"] },
  ]
  const root = await extensionPackage(tmp.path, {
    id: "test.menus",
    activation: ["onCompletion:formula"],
    fileViewers: null,
    answerActions,
    composerActions,
    codeFences,
    completions,
    menus,
  })
  const legacy = await extensionPackage(tmp.path, { id: "test.legacy-menus" })
  await ExtensionRegistry.link(root)
  await ExtensionRegistry.link(legacy)

  const client = createOpencodeClient({
    baseUrl: "http://localhost",
    fetch: (input, init) =>
      HttpApiApp.webHandler().handler(input instanceof Request ? input : new Request(input, init), context),
  })
  const expected = { answerActions, composerActions, codeFences, completions, menus }
  const list = await client.extension.list(undefined, { throwOnError: true })
  const item = list.data?.find((entry) => entry.id === "test.menus")
  expect(item?.contributes).toEqual(expected)
  expect(item?.warnings).toEqual(["menus.target:terminal"])
  expect(list.data?.find((entry) => entry.id === "test.legacy-menus")?.contributes).not.toHaveProperty("menus")
  const detail = await client.extension.get({ id: "test.menus" }, { throwOnError: true })
  expect(detail.data?.contributes).toEqual(expected)
  expect(detail.data?.warnings).toEqual(["menus.target:terminal"])
})

test("extension list and detail transmit status items verbatim beside commands and menus", async () => {
  await using tmp = await tmpdir()
  const commands = [{ id: "show-kernels", title: "Show kernels" }]
  const menus: ExtensionMenuContribution[] = [{ id: "kernels", title: "复制", targets: ["file"] }]
  const statusItems: ExtensionStatusItemContribution[] = [
    { id: "kernels", title: "WolframScript 内核", icon: "terminal", command: "show-kernels" },
    { id: "idle", title: "空闲" },
  ]
  const root = await extensionPackage(tmp.path, {
    id: "test.status-items",
    activation: ["onCommand:show-kernels"],
    fileViewers: null,
    commands,
    menus,
    statusItems,
  })
  const legacy = await extensionPackage(tmp.path, { id: "test.legacy-status-items" })
  await ExtensionRegistry.link(root)
  await ExtensionRegistry.link(legacy)

  const client = createOpencodeClient({
    baseUrl: "http://localhost",
    fetch: (input, init) =>
      HttpApiApp.webHandler().handler(input instanceof Request ? input : new Request(input, init), context),
  })
  const expected = { commands, menus, statusItems }
  const list = await client.extension.list(undefined, { throwOnError: true })
  expect(list.data?.find((entry) => entry.id === "test.status-items")?.contributes).toEqual(expected)
  expect(list.data?.find((entry) => entry.id === "test.legacy-status-items")?.contributes).not.toHaveProperty(
    "statusItems",
  )
  const detail = await client.extension.get({ id: "test.status-items" }, { throwOnError: true })
  expect(detail.data?.contributes).toEqual(expected)
})

test("retry rejects unknown, disabled, mutating and blocked extensions", async () => {
  await using tmp = await tmpdir()
  const root = await extensionPackage(tmp.path, { serverEntry: "dist/server.js", isolation: "inline" })
  const item = await ExtensionRegistry.link(root)
  const retryURL = `/global/extension/${item.id}/retry`
  expect((await request("/global/extension/test.missing/retry", "POST")).status).toBe(404)
  await ExtensionRegistry.setEnabled(item.id, false)
  expect((await request(retryURL, "POST")).status).toBe(409)
  await ExtensionRegistry.setEnabled(item.id, true)
  const release = ExtensionRuntime.beginMutation(item.id)
  try {
    expect((await request(retryURL, "POST")).status).toBe(409)
  } finally {
    release()
  }
  await Bun.write(
    path.join(root, "dist/server.js"),
    'export default { async activate() { return { dispose() { throw new Error("cannot dispose") } } } }',
  )
  await ExtensionRuntime.rpc({ id: item.id, method: "ping" }).catch(() => undefined)
  expect(await ExtensionRuntime.quiesce(item.id)).toEqual({ stopped: false, needsRestart: true })
  expect((await request(retryURL, "POST")).status).toBe(409)
  const detail = await request(`/global/extension/${item.id}`)
  expect((await detail.json()).server).toMatchObject({ runtime: "blocked", needsRestart: true })
})
