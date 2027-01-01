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
        brain: { advisor: "antigravity" },
        work: "same-as-brain",
      })
      yield* Effect.addFinalizer(() => assistant.remove(primary.id).pipe(Effect.ignore))
      const first = yield* assistant.prompt(primary.id, [{ type: "text", text: "model" }])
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
      expect(messages[0]?.parts.some((p) => p.type === "text" && p.text.includes("[Assistant handoff]"))).toBe(true)
      expect(
        messages
          .find((m) => m.info.id === second.messageID)
          ?.parts.some((p) => p.type === "text" && p.text.includes("[Assistant handoff]")),
      ).toBe(false)
      const rotated = yield* assistant.rotate(primary.id)
      expect(rotated.generation).toBe(2)
      expect(rotated.currentSessionID).not.toBe(first.sessionID)
      expect(() => requireBrain(first.sessionID)).toThrow()
      expect((yield* assistant.timeline(primary.id)).events.filter((e) => e.kind === "session_boundary")).toHaveLength(
        2,
      )
      const pending = yield* assistant.delegate(primary.id, { directory: instance.directory, task: "model" })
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
    }),
  { git: true },
  { timeout: 35_000 },
)
