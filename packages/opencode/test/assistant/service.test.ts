import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AssistantService } from "@/assistant/service"
import { Config } from "@/config/config"
import { Session } from "@/session/session"
import { AgentToolHost } from "@/agent-backend/tool-host"
import { requireBrain } from "@/tool/assistant"
import { ToolRegistry } from "@/tool/registry"
import { LocationLifecycle } from "@/project/location-lifecycle"
import { SessionPrompt } from "@/session/prompt"
import { requireInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    AssistantService.layer.pipe(
      Layer.provide([
        LocationLifecycle.defaultLayer,
        SessionPrompt.defaultLayer,
        Session.defaultLayer,
        Config.defaultLayer,
      ]),
    ),
    Session.defaultLayer,
    SessionPrompt.defaultLayer,
    LocationLifecycle.defaultLayer,
    Config.defaultLayer,
    ToolRegistry.defaultLayer,
  ).pipe(Layer.provideMerge(testInstanceStoreLayer)),
)

it.instance(
  "queues fake ACP brain prompts, rotates, gates tools, and dispatches confirmed work",
  () =>
    Effect.gen(function* () {
      const instance = yield* requireInstance
      const config = yield* Config.Service
      const old = yield* config.getGlobal()
      yield* config.updateGlobal({
        agent_backends: {
          antigravity: {
            type: "acp",
            command: [process.execPath, `${import.meta.dir}/../fixture/acp-agent.mjs`],
            env: { ACP_FIXTURE_CONFIG_OPTIONS: "1", ACP_FIXTURE_THOUGHT_LEVEL: "1" },
          },
        },
      })
      yield* Effect.addFinalizer(() =>
        config.updateGlobal({ agent_backends: old.agent_backends ?? {} }).pipe(Effect.ignore),
      )
      const assistant = yield* AssistantService.Service
      const sessions = yield* Session.Service
      const primary = yield* assistant.create({
        name: "Primary",
        primary: true,
        brain: { advisor: "antigravity", model: "fixture/other", reasoning: "focus" },
        work: "same-as-brain",
      })
      yield* Effect.addFinalizer(() => assistant.remove(primary.id).pipe(Effect.ignore))
      const target = yield* assistant.session(primary.id)
      expect(target.directory).toBe(primary.directory)
      expect((yield* sessions.get(target.sessionID)).channel?.reasoning).toBe("focus")
      expect(yield* assistant.session(primary.id)).toEqual(target)
      expect(yield* sessions.messages({ sessionID: target.sessionID })).toEqual([])
      const first = yield* assistant.prompt(primary.id, [{ type: "text", text: "model" }])
      expect(first.sessionID).toBe(target.sessionID)
      const second = yield* assistant.prompt(primary.id, [{ type: "text", text: "model" }])
      expect(second.sessionID).toBe(first.sessionID)
      expect(requireBrain(first.sessionID)).toBe(primary.id)
      const ordinary = yield* sessions.create({ channel: { kind: "acp", advisor: "antigravity" } })
      expect(() => requireBrain(ordinary.id)).toThrow("current assistant brain")
      const listed = (sessionID: typeof ordinary.id) =>
        AgentToolHost.list({ advisor: "antigravity", sessionID, depth: 0 })
      expect((yield* listed(first.sessionID)).map((t) => t.name)).toContain("assistant_memory_write")
      expect((yield* listed(ordinary.id)).map((t) => t.name)).not.toContain("assistant_memory_write")
      yield* pollWithTimeout(
        assistant
          .timeline(primary.id)
          .pipe(Effect.map((x) => (x.events.filter((e) => e.kind === "message").length >= 4 ? x : undefined))),
        "brain did not record both turns",
        "15 seconds",
      )
      const messages = yield* sessions.messages({ sessionID: first.sessionID })
      expect(messages[0]?.parts).toContainEqual(expect.objectContaining({ type: "text", synthetic: true, text: expect.stringContaining("[Assistant handoff]") }))
      expect([...Session.listGlobal()].some((session) => session.id === target.sessionID)).toBe(false)
      const scopedList = yield* (yield* LocationLifecycle.Service).provide(
        { directory: primary.directory, purpose: "session-run" },
        sessions.list({ directory: primary.directory, roots: true }),
      )
      expect(scopedList.some((session) => session.id === target.sessionID)).toBe(true)
      expect(
        messages
          .find((m) => m.info.id === second.messageID)
          ?.parts.some((p) => p.type === "text" && p.text.includes("[Assistant handoff]")),
      ).toBe(false)
      const rotated = yield* assistant.rotate(primary.id)
      expect(rotated.generation).toBe(2)
      expect(rotated.currentSessionID).not.toBe(first.sessionID)
      expect(() => requireBrain(first.sessionID)).toThrow()
      const next = yield* assistant.session(primary.id)
      expect(next.sessionID).toBe(rotated.currentSessionID)
      expect(yield* assistant.sessions(primary.id)).toMatchObject([
        { sessionID: next.sessionID, generation: 2, current: true, startReason: "manual", title: "Primary" },
        { sessionID: first.sessionID, generation: 1, current: false, startReason: "initial", endReason: "manual", timeUpdated: expect.any(Number), preview: "model" },
      ])
      expect((yield* assistant.activate(primary.id, ordinary.id).pipe(Effect.flip)).code).toBe(404)
      const prompts = yield* SessionPrompt.Service
      const lifecycle = yield* LocationLifecycle.Service
      const reply = yield* lifecycle.provide({ directory: next.directory, purpose: "session-run" },
        prompts.prompt({ sessionID: next.sessionID, parts: [{ type: "text", text: "model" }] }),
      )
      expect(reply.info.role).toBe("assistant")
      const direct = yield* sessions.messages({ sessionID: next.sessionID })
      expect(direct[0]?.parts).toContainEqual(expect.objectContaining({ type: "text", synthetic: true, text: expect.stringContaining("[Assistant handoff]") }))
      expect((yield* assistant.timeline(primary.id)).events.some((event) => event.messageID === reply.info.id)).toBe(true)
      expect((yield* assistant.timeline(primary.id)).events.filter((e) => e.kind === "session_boundary")).toHaveLength(
        2,
      )
      const activated = yield* assistant.activate(primary.id, first.sessionID)
      expect(activated).toMatchObject({ currentSessionID: first.sessionID, generation: 1 })
      expect(yield* assistant.session(primary.id)).toEqual(target)
      yield* assistant.activate(primary.id, first.sessionID)
      expect((yield* assistant.sessions(primary.id)).map((item) => [item.generation, item.current, item.endReason])).toEqual([
        [2, false, "switched"], [1, true, undefined],
      ])
      expect(requireBrain(first.sessionID)).toBe(primary.id)
      expect(() => requireBrain(next.sessionID)).toThrow()
      expect((yield* listed(first.sessionID)).map((t) => t.name)).toContain("assistant_memory_write")
      expect((yield* listed(next.sessionID)).map((t) => t.name)).not.toContain("assistant_memory_write")
      const continued = yield* lifecycle.provide({ directory: target.directory, purpose: "session-run" },
        prompts.prompt({ sessionID: first.sessionID, parts: [{ type: "text", text: "continue" }] }),
      )
      const continuedMessages = yield* sessions.messages({ sessionID: first.sessionID })
      expect(continuedMessages.flatMap((m) => m.parts).filter((p) => p.type === "text" && p.text.startsWith("[Assistant handoff]"))).toHaveLength(1)
      const timeline = (yield* assistant.timeline(primary.id)).events
      expect(timeline.filter((event) => event.kind === "session_boundary")).toHaveLength(3)
      expect(timeline).toContainEqual(expect.objectContaining({ kind: "session_boundary", sessionID: first.sessionID, data: { generation: 1, reason: "activated" } }))
      expect(timeline.some((event) => event.messageID === continued.info.id)).toBe(true)
      expect((yield* assistant.rotate(primary.id)).generation).toBe(3)
      const pending = yield* assistant.delegate(primary.id, { directory: instance.directory, task: "reasoning" })
      expect(pending.status).toBe("waiting_confirm")
      expect(pending.sessionID).toBeUndefined()
      yield* assistant.confirm(primary.id, pending.id)
      const done = yield* pollWithTimeout(
        assistant
          .work(primary.id)
          .pipe(Effect.map((items) => items.find((x) => x.id === pending.id && ["done", "failed"].includes(x.status)))),
        "work did not complete",
        "15 seconds",
      )
      expect(done.status).toBe("done")
      if (!done.sessionID) throw new Error("No work session")
      const work = yield* sessions.get(done.sessionID)
      expect(work.directory).toBe(instance.directory)
      expect(work.parentID).toBeUndefined()
      expect(work.channel?.reasoning).toBe("focus")
      expect((yield* sessions.messages({ sessionID: work.id })).flatMap((m) => m.parts)).toContainEqual(
        expect.objectContaining({ type: "text", text: "MODEL=fixture/other REASONING=focus" }),
      )
    }),
  { git: true },
  { timeout: 35_000 },
)
