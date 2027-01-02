import { afterEach, describe, expect } from "bun:test"
import { Cause, Deferred, Effect, Fiber, Layer, Stream } from "effect"
import { Agent } from "@/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Bus } from "@/bus"
import { Permission } from "@/permission"
import { Provider } from "@/provider/provider"
import { ModelID, ProviderID } from "@/provider/schema"
import { Question } from "@/question"
import { SessionInput } from "@/session/input"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { SessionControlTool } from "@/tool/session_control"
import type { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncate"
import { disposeAllInstances, provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

afterEach(disposeAllInstances)

const it = testEffect(
  Layer.mergeAll(
    Agent.defaultLayer,
    BackgroundJob.defaultLayer,
    Bus.layer,
    Permission.defaultLayer,
    Provider.defaultLayer,
    Question.defaultLayer,
    Session.defaultLayer,
    SessionInput.defaultLayer,
    SessionStatus.defaultLayer,
    Truncate.defaultLayer,
  ),
)

const init = Effect.gen(function* () {
  return yield* (yield* SessionControlTool).init()
})

function capture(sessionID: SessionID) {
  const asks: Parameters<Tool.Context["ask"]>[0][] = []
  const ctx: Tool.Context = {
    sessionID,
    callID: "test-call",
    messageID: MessageID.ascending(),
    agent: "build",
    abort: new AbortController().signal,
    messages: [],
    metadata: () => Effect.void,
    ask: (request) => Effect.sync(() => void asks.push(request)),
  }
  return { ctx, asks }
}

function expectFailure<A, E, R>(effect: Effect.Effect<A, E, R>, expected: string) {
  return effect.pipe(
    Effect.exit,
    Effect.map((exit) => {
      expect(exit._tag).toBe("Failure")
      if (exit._tag === "Failure") expect(Cause.pretty(exit.cause)).toContain(expected)
    }),
  )
}

const askPermission = Effect.fn("SessionControlTest.askPermission")(function* (
  sessionID: SessionID,
  requires?: Permission.AskInput["requires"],
) {
  const permissions = yield* Permission.Service
  const events = yield* (yield* Bus.Service).subscribe(Permission.Event.Asked)
  const fiber = yield* permissions
    .ask({
      sessionID,
      permission: "edit",
      patterns: ["file.ts"],
      always: ["*"],
      metadata: {},
      ruleset: [],
      requires,
    })
    .pipe(Effect.forkScoped)
  const event = yield* events.pipe(
    Stream.filter((event) => event.properties.sessionID === sessionID),
    Stream.runHead,
  )
  if (event._tag === "None") throw new Error("Permission event was not published")
  return { request: event.value.properties, fiber }
})

describe("tool.session_control", () => {
  it.instance("rejects self and ancestors before asking", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const parent = yield* sessions.create()
      const child = yield* sessions.create({ parentID: parent.id })
      const { ctx, asks } = capture(child.id)
      const tool = yield* init
      yield* expectFailure(tool.execute({ session_id: child.id, action: { kind: "status" } }, ctx), "current session")
      yield* expectFailure(tool.execute({ session_id: parent.id, action: { kind: "status" } }, ctx), "ancestor session")
      expect(asks).toEqual([])
    }),
  )

  it.instance("recognizes descendants and launched sessions, and scopes an unrelated ask to its exact ID", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const caller = yield* sessions.create()
      const child = yield* sessions.create({ parentID: caller.id })
      const descendant = yield* sessions.create({ parentID: child.id })
      const launched = yield* sessions.create({ controller: { sessionID: caller.id, via: "launch" } })
      const unrelated = yield* sessions.create()
      const { ctx, asks } = capture(caller.id)
      const tool = yield* init
      for (const [target, controlled] of [
        [descendant, true],
        [launched, true],
        [unrelated, false],
      ] as const) {
        const result = yield* tool.execute({ session_id: target.id, action: { kind: "status" } }, ctx)
        expect(result.metadata.status).toEqual({ type: "idle" })
        expect(asks.at(-1)).toMatchObject({
          permission: "session_control",
          patterns: [`status:${target.id}`],
          always: [controlled ? "status:*" : `status:${target.id}`],
          metadata: { session_id: target.id, action: "status", controlled },
        })
      }
    }),
  )

  it.instance("rejects a different directory even for a controlled target", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const caller = yield* sessions.create()
      const target = yield* provideTmpdirInstance(() =>
        sessions.create({ controller: { sessionID: caller.id, via: "launch" } }),
      )
      const { ctx, asks } = capture(caller.id)
      const tool = yield* init
      yield* expectFailure(
        tool.execute({ session_id: target.id, action: { kind: "status" } }, ctx),
        "another workspace",
      )
      expect(asks).toEqual([])
    }),
  )

  it.instance("does not apply a controlled wildcard approval to a pending or future unrelated request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const permissions = yield* Permission.Service
        const bus = yield* Bus.Service
        const caller = yield* sessions.create()
        const child = yield* sessions.create({ parentID: caller.id })
        const unrelated = yield* sessions.create()
        const tool = yield* init
        const { ctx } = capture(caller.id)
        const scoped = {
          ...ctx,
          ask: (input: Parameters<Tool.Context["ask"]>[0]) =>
            permissions
              .ask({
                ...input,
                sessionID: caller.id,
                ruleset: [],
              })
              .pipe(Effect.orDie),
        }
        const start = (target: SessionID) =>
          Effect.gen(function* () {
            const events = yield* bus.subscribe(Permission.Event.Asked)
            const run = yield* tool
              .execute({ session_id: target, action: { kind: "status" } }, scoped)
              .pipe(Effect.forkScoped)
            const asked = yield* events.pipe(
              Stream.filter((item) => item.properties.patterns.includes(`status:${target}`)),
              Stream.runHead,
            )
            if (asked._tag === "None") throw new Error("Expected a permission request")
            return { requestID: asked.value.properties.id, run }
          })
        const pending = yield* start(unrelated.id)
        const controlled = yield* start(child.id)
        yield* permissions.reply({ requestID: controlled.requestID, reply: "always" })
        yield* Fiber.join(controlled.run)
        expect((yield* permissions.list()).map((request) => request.id)).toContain(pending.requestID)
        yield* permissions.reply({ requestID: pending.requestID, reply: "once" })
        yield* Fiber.join(pending.run)
        const future = yield* start(unrelated.id)
        yield* permissions.reply({ requestID: future.requestID, reply: "always" })
        yield* Fiber.join(future.run)
        expect(
          (yield* tool.execute({ session_id: unrelated.id, action: { kind: "status" } }, scoped)).metadata.session_id,
        ).toBe(unrelated.id)
      }),
    ),
  )

  it.instance("round-trips controller and preserves it when the title and channel binding change", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const caller = yield* sessions.create()
      const controller = { sessionID: caller.id, via: "launch" } as const
      const target = yield* sessions.create({ controller, channel: { kind: "cli", advisor: "codex", model: "old" } })
      expect((yield* sessions.get(target.id)).controller).toEqual(controller)
      yield* sessions.setTitle({ sessionID: target.id, title: "Renamed" })
      yield* sessions.setChannel({ sessionID: target.id, channel: { kind: "cli", advisor: "codex" } })
      expect(yield* sessions.get(target.id)).toMatchObject({ controller, title: "Renamed" })
      expect((yield* sessions.get(target.id)).channel).toEqual({ kind: "cli", advisor: "codex" })
    }),
  )

  it.instance("refuses once when the caller denies a primary or additional permission", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const caller = yield* sessions.create({
          permission: [
            { permission: "edit", pattern: "*", action: "deny" },
            { permission: "external_directory", pattern: "*", action: "deny" },
          ],
        })
        const target = yield* sessions.create({ parentID: caller.id })
        const { request } = yield* askPermission(target.id, [
          { permission: "external_directory", patterns: ["/elsewhere"] },
        ])
        const { ctx, asks } = capture(caller.id)
        const tool = yield* init
        const approve = {
          session_id: target.id,
          action: { kind: "reply_permission", request_id: request.id, reply: "once" },
        } as const
        yield* expectFailure(tool.execute(approve, ctx), "Caller rules deny permission edit")
        const allowedEdit = yield* sessions.create({
          permission: [
            { permission: "edit", pattern: "*", action: "allow" },
            { permission: "external_directory", pattern: "*", action: "deny" },
          ],
        })
        yield* expectFailure(
          tool.execute(approve, { ...ctx, sessionID: allowedEdit.id }),
          "Caller rules deny permission external_directory",
        )
        expect(asks).toHaveLength(2)
        expect((yield* (yield* Permission.Service).list()).map((item) => item.id)).toContain(request.id)
      }),
    ),
  )

  it.instance("prompts on underlying ask and settles once without remembering the target's wildcard", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const caller = yield* sessions.create({ permission: [{ permission: "edit", pattern: "*", action: "ask" }] })
        const target = yield* sessions.create({ parentID: caller.id })
        const { request, fiber } = yield* askPermission(target.id)
        const { ctx, asks } = capture(caller.id)
        const tool = yield* init
        const result = yield* tool.execute(
          {
            session_id: target.id,
            action: { kind: "reply_permission", request_id: request.id, reply: "once" },
          },
          ctx,
        )
        expect(result.metadata.reply).toBe("once")
        expect(asks[1]).toMatchObject({
          permission: "edit",
          patterns: ["file.ts"],
          always: [],
          metadata: { delegatedFor: target.id, requestID: request.id },
        })
        yield* Fiber.join(fiber)
        const next = yield* askPermission(target.id)
        expect(next.request.id).not.toBe(request.id)
      }),
    ),
  )

  it.instance("shows a pending question, refuses to answer it for another session, then settles it for its owner", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const caller = yield* sessions.create()
        const target = yield* sessions.create({ parentID: caller.id })
        const other = yield* sessions.create({ parentID: caller.id })
        const questions = yield* Question.Service
        const events = yield* (yield* Bus.Service).subscribe(Question.Event.Asked)
        const fiber = yield* questions
          .ask({
            sessionID: target.id,
            questions: [{ question: "Which option?", header: "Option", options: [] }],
          })
          .pipe(Effect.forkScoped)
        const event = yield* Stream.runHead(events)
        if (event._tag === "None") throw new Error("Question event was not published")
        const request_id = event.value.properties.id
        const tool = yield* init
        const { ctx } = capture(caller.id)
        const snapshot = yield* tool.execute({ session_id: target.id, action: { kind: "status" } }, ctx)
        expect(snapshot.metadata.pending_questions).toEqual([{ id: request_id, questions: ["Which option?"] }])
        const action = { kind: "reply_question", request_id, answers: [["First"]] } as const
        yield* expectFailure(tool.execute({ session_id: other.id, action }, ctx), "not pending for the target session")
        yield* tool.execute({ session_id: target.id, action }, ctx)
        expect(yield* Fiber.join(fiber)).toEqual([["First"]])
      }),
    ),
  )

  it.instance("admits a deferred send, tags its source, then requests an explicit drain", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const inbox = yield* SessionInput.Service
      const caller = yield* sessions.create()
      const target = yield* sessions.create({ parentID: caller.id })
      const { ctx } = capture(caller.id)
      const admissions: SessionInput.AdmitInput[] = []
      const tool = yield* init.pipe(
        Effect.provideService(SessionInput.Service, {
          ...inbox,
          admit: (input) => Effect.sync(() => void admissions.push(input)).pipe(Effect.andThen(inbox.admit(input))),
        }),
      )
      const requestDrain = (id: SessionID, source: string) =>
        Effect.gen(function* () {
          expect(id).toBe(target.id)
          expect(source).toBe("explicit-drain")
          expect(yield* inbox.pending(id)).toMatchObject([
            {
              delivery: "deferred",
              prompt: {
                text: "Follow up",
                metadata: { kind: "session-control-injection", source: "session-control", from: caller.id },
              },
            },
          ])
        })
      const result = yield* tool.execute(
        { session_id: target.id, action: { kind: "send", prompt: "Follow up" } },
        {
          ...ctx,
          extra: { promptOps: { requestDrain } },
        },
      )
      expect(admissions).toMatchObject([{ id: result.metadata.input_id, source: "session-control" }])
    }),
  )

  it.instance("cancels a running local session and reports idle targets accurately", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const statuses = yield* SessionStatus.Service
      const caller = yield* sessions.create()
      const target = yield* sessions.create({ parentID: caller.id })
      const { ctx } = capture(caller.id)
      const cancelled: SessionID[] = []
      const cancel = (id: SessionID) =>
        Effect.sync(() => void cancelled.push(id)).pipe(Effect.andThen(statuses.set(id, { type: "idle" })))
      const tool = yield* init
      const params = { session_id: target.id, action: { kind: "interrupt" } } as const
      yield* statuses.set(target.id, { type: "busy" })
      expect((yield* tool.execute(params, { ...ctx, extra: { promptOps: { cancel } } })).metadata.interrupted).toBe(
        true,
      )
      expect((yield* tool.execute(params, ctx)).metadata.interrupted).toBe(false)
      expect(cancelled).toEqual([target.id])
    }),
  )

  it.instance("routes a channel send to the asynchronous prompt runner instead of the native inbox", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const caller = yield* sessions.create()
      const target = yield* sessions.create({ channel: { kind: "cli", advisor: "codex" } })
      const { ctx } = capture(caller.id)
      const tool = yield* init
      const prompts: Parameters<NonNullable<Tool.Context["launchPrompt"]>>[0][] = []
      yield* tool.execute(
        { session_id: target.id, action: { kind: "send", prompt: "Hello" } },
        {
          ...ctx,
          launchPrompt: (prompt) => Effect.sync(() => void prompts.push(prompt)),
        },
      )
      expect(prompts).toMatchObject([
        { sessionID: target.id, parts: [{ text: `[Message from session ${caller.id}]\n\nHello` }] },
      ])
      expect(yield* (yield* SessionInput.Service).pending(target.id)).toEqual([])
    }),
  )

  it.instance("dispatches external send and stop to external control, not the native prompt runner", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const caller = yield* sessions.create()
      const target = yield* sessions.create({
        parentID: caller.id,
        external: {
          advisor: "codex",
          historical: true,
          sourceMessageID: MessageID.ascending(),
          sourcePartID: PartID.ascending(),
          callID: "external",
        },
      })
      const { ctx } = capture(caller.id)
      const tool = yield* init
      for (const action of [{ kind: "send", prompt: "Hello" }, { kind: "interrupt" }] as const) {
        yield* expectFailure(
          tool.execute({ session_id: target.id, action }, ctx),
          "External consultation is no longer controllable",
        )
      }
    }),
  )

  it.instance("returns immediately if idle, times out if busy, and respects caller cancellation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const statuses = yield* SessionStatus.Service
        const caller = yield* sessions.create()
        const target = yield* sessions.create({ parentID: caller.id })
        const { ctx } = capture(caller.id)
        const tool = yield* init
        const params = { session_id: target.id, action: { kind: "wait", until: "idle", timeout_ms: 1000 } } as const
        expect((yield* tool.execute(params, ctx)).metadata).toMatchObject({ reached: "idle", timed_out: false })
        yield* statuses.set(target.id, { type: "busy" })
        expect(
          (yield* tool.execute({ ...params, action: { ...params.action, timeout_ms: 1 } }, ctx)).metadata,
        ).toMatchObject({
          timed_out: true,
          status: { type: "busy" },
        })
        const abort = new AbortController()
        const ready = yield* Deferred.make<void>()
        const waiter = yield* tool
          .execute(params, {
            ...ctx,
            abort: abort.signal,
            ask: () => Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
          })
          .pipe(Effect.forkScoped)
        yield* Deferred.await(ready)
        abort.abort()
        expect((yield* Fiber.await(waiter))._tag).toBe("Failure")
        yield* statuses.set(target.id, { type: "idle" })
      }),
    ),
  )

  it.instance("waits on target attention events without reacting to another session's events", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const permissions = yield* Permission.Service
        const statuses = yield* SessionStatus.Service
        const bus = yield* Bus.Service
        const caller = yield* sessions.create()
        const target = yield* sessions.create({ parentID: caller.id })
        const other = yield* sessions.create()
        const { ctx } = capture(caller.id)
        const ready = yield* Deferred.make<void>()
        const tool = yield* init.pipe(
          Effect.provideService(Permission.Service, {
            ...permissions,
            list: () => permissions.list().pipe(Effect.tap(() => Deferred.succeed(ready, undefined))),
          }),
        )
        yield* statuses.set(target.id, { type: "busy" })
        const waiter = yield* tool
          .execute({ session_id: target.id, action: { kind: "wait", timeout_ms: 2000 } }, ctx)
          .pipe(Effect.forkScoped)
        yield* Deferred.await(ready)
        yield* bus.publish(SessionStatus.Event.Status, { sessionID: other.id, status: { type: "idle" } })
        const { request } = yield* askPermission(target.id)
        expect((yield* Fiber.join(waiter)).metadata).toMatchObject({
          reached: "permission",
          timed_out: false,
          pending_permissions: [{ id: request.id }],
        })
        expect((yield* tool.execute({ session_id: target.id, action: { kind: "wait" } }, ctx)).metadata.reached).toBe(
          "permission",
        )
        yield* statuses.set(target.id, { type: "idle" })
      }),
    ),
  )

  it.instance(
    "validates and forwards model and variant overrides on native send, and updates ACP model before channel send",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const inbox = yield* SessionInput.Service
        const caller = yield* sessions.create()
        const target = yield* sessions.create({
          controller: { sessionID: caller.id, via: "launch" },
          model: { providerID: ProviderID.make("test"), id: ModelID.make("base-model") },
        })
        const acpTarget = yield* sessions.create({
          controller: { sessionID: caller.id, via: "launch" },
          channel: { kind: "acp", advisor: "codex", model: "old-model" },
        })
        const cliTarget = yield* sessions.create({
          controller: { sessionID: caller.id, via: "launch" },
          channel: { kind: "cli", advisor: "codex" },
        })
        const externalTarget = yield* sessions.create({
          parentID: caller.id,
          external: {
            advisor: "codex",
            historical: false,
            sourceMessageID: MessageID.ascending(),
            sourcePartID: PartID.ascending(),
            callID: "external-model-test",
          },
        })
        const { ctx, asks } = capture(caller.id)
        const tool = yield* init

        // Rejects invalid format, unknown variant, CLI model override, ACP variant, and external overrides before asking.
        yield* expectFailure(
          tool.execute({ session_id: target.id, action: { kind: "send", prompt: "Hi", model: "bad-format" } }, ctx),
          "provider/model format",
        )
        yield* expectFailure(
          tool.execute(
            {
              session_id: target.id,
              action: { kind: "send", prompt: "Hi", model: "test/reasoning-model", variant: "invalid" },
            },
            ctx,
          ),
          'Unknown variant "invalid"',
        )
        yield* expectFailure(
          tool.execute({ session_id: cliTarget.id, action: { kind: "send", prompt: "Hi", model: "gpt-5" } }, ctx),
          "CLI channel sessions do not support overriding model or variant",
        )
        yield* expectFailure(
          tool.execute({ session_id: acpTarget.id, action: { kind: "send", prompt: "Hi", variant: "high" } }, ctx),
          "variant is only supported for native OpenCode sessions",
        )
        yield* expectFailure(
          tool.execute(
            { session_id: externalTarget.id, action: { kind: "send", prompt: "Hi", model: "test/base-model" } },
            ctx,
          ),
          "External consultation sessions do not support overriding model or variant",
        )
        expect(asks).toEqual([])

        // Native send with model + variant queues resolved model override.
        const drained: SessionID[] = []
        const nativeRes = yield* tool.execute(
          {
            session_id: target.id,
            action: { kind: "send", prompt: "Switch model", model: "test/reasoning-model", variant: "high" },
          },
          { ...ctx, extra: { promptOps: { requestDrain: (id: SessionID) => Effect.sync(() => void drained.push(id)) } } },
        )
        expect(nativeRes.metadata).toMatchObject({ model: "test/reasoning-model", variant: "high" })
        expect(drained).toEqual([target.id])
        expect(yield* inbox.pending(target.id)).toMatchObject([
          {
            prompt: {
              text: "Switch model",
              model: { providerID: "test", modelID: "reasoning-model", variant: "high" },
            },
          },
        ])

        // Native send with variant only resolves against target's current model.
        const variantTarget = yield* sessions.create({
          controller: { sessionID: caller.id, via: "launch" },
          model: { providerID: ProviderID.make("test"), id: ModelID.make("reasoning-model") },
        })
        yield* tool.execute(
          { session_id: variantTarget.id, action: { kind: "send", prompt: "Lower effort", variant: "low" } },
          { ...ctx, extra: { promptOps: { requestDrain: () => Effect.void } } },
        )
        expect(yield* inbox.pending(variantTarget.id)).toMatchObject([
          {
            prompt: {
              text: "Lower effort",
              model: { providerID: "test", modelID: "reasoning-model", variant: "low" },
            },
          },
        ])

        // ACP send with model updates the channel model before launching the prompt.
        const calls: string[] = []
        const acpRes = yield* tool.execute(
          { session_id: acpTarget.id, action: { kind: "send", prompt: "Use new ACP model", model: "new-model" } },
          {
            ...ctx,
            extra: {
              promptOps: {
                updateChannelModel: (_id: SessionID, model: string) =>
                  Effect.sync(() => void calls.push(`update:${model}`)),
              },
            },
            launchPrompt: () => Effect.sync(() => void calls.push("launch")),
          },
        )
        expect(acpRes.metadata).toMatchObject({ channel: "acp", model: "new-model" })
        expect(calls).toEqual(["update:new-model", "launch"])
      }),
    {
      config: {
        provider: {
          test: {
            npm: "@ai-sdk/openai-compatible",
            name: "Test",
            options: { baseURL: "http://127.0.0.1:1/v1", apiKey: "test-key" },
            models: {
              "base-model": { id: "base-model", name: "Base Model" },
              "reasoning-model": {
                id: "reasoning-model",
                name: "Reasoning Model",
                variants: { low: {}, high: {} },
              },
            },
          },
        },
      },
    },
  )
})
