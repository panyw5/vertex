import { expect, mock, test } from "bun:test"
import type { AnswerAction, ExtensionRpc, ExtensionRpcOptions } from "@opencode-ai/extension-kit/web"
import { registerAnswerAction } from "../src/action"
import { maxTextLength, rpc } from "../src/contract"
import { createService, maxCachedTurns } from "../src/server"

const live = new AbortController().signal
const workspace = { directory: "/paper", signal: live }
const scope = { sessionID: "session-a", turnID: "turn-1" }

function fixture() {
  const service = createService()
  const call = rpc.bind(
    bridge((method, input, options) => {
      if (method !== "getFormulas" && method !== "extractFormulas") throw new Error(`Unknown RPC: ${method}`)
      return service.rpc[method](input, { ...workspace, ...options })
    }),
  )
  return { ...service, call }
}

function bridge(
  call: (method: string, input?: unknown, options?: ExtensionRpcOptions) => Promise<unknown>,
): ExtensionRpc {
  // The fake transport is untyped on the wire, just as the production bridge is.
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
  return { call: call as ExtensionRpc["call"] }
}

async function rejects(operation: Promise<unknown> | void, fields: { code: string } | { name: string }) {
  let error: unknown
  try {
    await operation
  } catch (cause) {
    error = cause
  }
  expect(error).toMatchObject(fields)
}

test("isolates lookup by workspace, session, turn and exact result ID", async () => {
  const { call } = fixture()
  const first = await call("extractFormulas", { ...scope, text: "$a$" })
  const lookup = { ...scope, resultID: first.id }
  expect(await call("getFormulas", lookup, { directory: "/other" })).toBeNull()
  expect(await call("getFormulas", { ...lookup, sessionID: "session-b" })).toBeNull()
  expect(await call("getFormulas", { ...lookup, turnID: "turn-2" })).toBeNull()
  await call("extractFormulas", { ...scope, sessionID: "session-b", text: "$b$" })
  await call("extractFormulas", { ...scope, turnID: "turn-2", text: "$c$" })
  await call("extractFormulas", { ...scope, text: "$d$" }, { directory: "/other" })
  expect(await call("getFormulas", lookup)).toEqual({
    id: first.id,
    formulas: [{ kind: "inline", latex: "a" }],
    truncated: false,
  })
  const second = await call("extractFormulas", { ...scope, text: "no math" })
  expect(await call("getFormulas", lookup)).toBeNull()
  expect(await call("getFormulas", scope)).toEqual({ id: second.id, formulas: [], truncated: false })
})

test("evicts least recently used turn and disposes the cache", async () => {
  const { call, dispose } = fixture()
  for (let n = 0; n < maxCachedTurns; n++) {
    await call("extractFormulas", { ...scope, turnID: String(n), text: "$x$" })
  }
  expect(await call("getFormulas", { ...scope, turnID: "0" })).not.toBeNull()
  await call("extractFormulas", { ...scope, turnID: "extra", text: "$x$" })
  expect(await call("getFormulas", { ...scope, turnID: "1" })).toBeNull()
  expect(await call("getFormulas", { ...scope, turnID: "0" })).not.toBeNull()
  await dispose()
  await rejects(call("getFormulas", scope), { code: "unavailable" })
})

test("rejects invalid or oversized input and never stores an already aborted request", async () => {
  const { call, rpc: handlers } = fixture()
  await rejects(handlers.extractFormulas(null, workspace), { code: "invalid_input" })
  await rejects(handlers.getFormulas({ ...scope, resultID: 5 }, workspace), { code: "invalid_input" })
  await rejects(handlers.getFormulas(scope, { signal: live }), { code: "invalid_input" })
  await rejects(call("extractFormulas", { ...scope, text: "a".repeat(maxTextLength + 1) }), { code: "answer_too_long" })
  await rejects(call("extractFormulas", { ...scope, text: "$a$" }, { signal: AbortSignal.abort() }), {
    name: "AbortError",
  })
  expect(await call("getFormulas", scope)).toBeNull()
})

test("registers the proposed action and waits for keyed panel open", async () => {
  const call = mock(async () => ({ id: "result-1" }))
  const dispose = mock(() => {})
  const register = mock((_: AnswerAction) => ({ dispose }))
  const handle = registerAnswerAction({ answerActions: { register }, rpc: bridge(call) })
  const action = register.mock.calls[0][0]
  expect(action.id).toBe("extract-formulas")
  const opened = Promise.withResolvers<void>()
  const open = mock(() => opened.promise)
  const complete = mock(() => {})
  const run = Promise.resolve(action.run({ ...workspace, ...scope, text: "$a$", panels: { open } })).then(complete)
  await Promise.resolve()
  expect(call).toHaveBeenCalledWith("extractFormulas", { ...scope, text: "$a$" }, workspace)
  expect(open).toHaveBeenCalledWith("formulas", { key: scope.turnID, state: { resultID: "result-1" } })
  expect(complete).not.toHaveBeenCalled()
  opened.resolve()
  await run
  handle?.dispose()
  expect(dispose).toHaveBeenCalledTimes(1)
})

test("ignores a late extraction after cancellation and tolerates old SDKs", async () => {
  const response = Promise.withResolvers<{ id: string }>()
  const call = mock(() => response.promise)
  const transport = bridge(call)
  expect(registerAnswerAction({ rpc: transport })).toBeUndefined()
  const register = mock((_: AnswerAction) => ({ dispose() {} }))
  registerAnswerAction({ rpc: transport, answerActions: { register } })
  const controller = new AbortController()
  const open = mock(async () => {})
  const run = register.mock.calls[0][0].run({
    ...workspace,
    ...scope,
    signal: controller.signal,
    text: "$x$",
    panels: { open },
  })
  controller.abort()
  response.resolve({ id: "late" })
  await rejects(run, { name: "AbortError" })
  expect(open).not.toHaveBeenCalled()
})
