import { afterEach, describe, expect } from "bun:test"
import { Cause, Effect, Exit, Layer } from "effect"
import os from "node:os"
import path from "node:path"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { Session } from "@/session/session"
import { MessageID, type SessionID } from "@/session/schema"
import { SessionLaunchTool } from "@/tool/session_launch"
import { directoryPattern } from "@/tool/external-directory"
import type { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncate"
import { disposeAllInstances, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { childReadLayer, readFromChild } from "./launch-directory-fixture"

afterEach(disposeAllInstances)

const it = testEffect(
  Layer.mergeAll(Agent.defaultLayer, Config.defaultLayer, childReadLayer, Provider.defaultLayer, Session.defaultLayer, Truncate.defaultLayer)
    .pipe(Layer.provideMerge(testInstanceStoreLayer)),
)

function capture(sessionID: SessionID) {
  const prompts: Parameters<NonNullable<Tool.Context["launchPrompt"]>>[0][] = []
  const permissions: Parameters<Tool.Context["ask"]>[0][] = []
  const context: Tool.Context = {
    sessionID,
    messageID: MessageID.ascending(),
    agent: "build",
    abort: new AbortController().signal,
    messages: [],
    metadata: () => Effect.void,
    ask: (input) => Effect.sync(() => void permissions.push(input)),
    launchPrompt: (input) => Effect.sync(() => void prompts.push(input)),
  }
  return { context, prompts, permissions }
}

describe("tool.session_launch", () => {
  it.instance("rejects broad scopes and grants the confirmed external directory to the child", () =>
    Effect.gen(function* () {
      const caller = yield* (yield* Session.Service).create()
      const { context, permissions } = capture(caller.id)
      const tool = yield* (yield* SessionLaunchTool).init()
      const params = { target: { kind: "opencode", agent: "build" }, prompt: "Read the other repo" } as const
      for (const directory of [path.parse(os.homedir()).root, os.homedir(), path.dirname(os.homedir())]) {
        const result = yield* tool.execute({ ...params, directories: [directory] }, context).pipe(Effect.exit)
        expect(Exit.isFailure(result) && String(Cause.squash(result.cause))).toContain("ancestor of home")
      }
      expect(permissions).toEqual([])
      const external = yield* tmpdirScoped()
      const result = yield* tool.execute({ ...params, directories: [external] }, context)
      const pattern = directoryPattern(external)
      expect(permissions[0]).toMatchObject({
        requires: [{ permission: "external_directory", patterns: [pattern] }],
        metadata: { directories: [external] },
      })
      const child = yield* (yield* Session.Service).get(result.metadata.session_id)
      expect(child.permission).toEqual([{ permission: "external_directory", pattern, action: "allow" }])
      expect((yield* readFromChild(child, context, external)).output).toContain("approved child directory")
    }),
  )
  it.instance("schedules a native prompt in a new root session", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const parent = yield* sessions.create()
      const deny = { permission: "edit", pattern: "*", action: "deny" } as const
      const caller = yield* sessions.create({ parentID: parent.id, permission: [deny] })
      const { context, prompts, permissions } = capture(caller.id)
      const tool = yield* (yield* SessionLaunchTool).init()
      const result = yield* tool.execute(
        { title: "Review", target: { kind: "opencode", agent: "build" }, prompt: "Summarize the docs." },
        context,
      )
      const created = yield* sessions.get(result.metadata.session_id)
      expect(created.parentID).toBeUndefined()
      expect(created.controller).toEqual({ sessionID: caller.id, via: "launch" })
      expect(created.directory).toBe(caller.directory)
      expect(created.projectID).toBe(caller.projectID)
      expect(created.agent).toBe("build")
      expect(created.permission).toEqual([deny])
      expect(result.metadata.status).toBe("scheduled")
      expect(permissions[0]?.patterns).toEqual(["opencode:build"])
      expect(prompts).toEqual([
        { sessionID: created.id, agent: "build", parts: [{ type: "text", text: "Summarize the docs." }] },
      ])
    }),
  )

  it.instance(
    "binds an ACP model to a top-level session and submits its prompt",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const caller = yield* sessions.create()
        const { context, prompts, permissions } = capture(caller.id)
        const tool = yield* (yield* SessionLaunchTool).init()
        const target = { kind: "acp", advisor: "codex", model: "fixture-model" } as const
        const result = yield* tool.execute({ target, prompt: "Hello" }, context)
        const created = yield* sessions.get(result.metadata.session_id)
        expect(created.parentID).toBeUndefined()
        expect(created.controller).toEqual({ sessionID: caller.id, via: "launch" })
        expect(created.channel).toEqual(target)
        expect(permissions[0]?.patterns).toEqual(["acp:codex"])
        expect(prompts).toEqual([{ sessionID: created.id, parts: [{ type: "text", text: "Hello" }] }])
      }),
    { config: { agent_backends: { codex: { type: "acp", command: [process.execPath] } } } },
  )

  it.instance("does not create or start a session on denial or invalid target", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const caller = yield* sessions.create()
      const { context, prompts } = capture(caller.id)
      const tool = yield* (yield* SessionLaunchTool).init()
      const native = { kind: "opencode", agent: "build" } as const
      const denied = yield* tool
        .execute({ target: native, prompt: "Hello" }, { ...context, ask: () => Effect.die("denied") })
        .pipe(Effect.exit)
      expect(Exit.isFailure(denied)).toBe(true)
      const badModel = yield* tool
        .execute({ target: { ...native, model: "unknown-provider/unknown-model" }, prompt: "Hello" }, context)
        .pipe(Effect.exit)
      expect(Exit.isFailure(badModel)).toBe(true)
      const badAdvisor = yield* tool
        .execute({ target: { kind: "acp", advisor: "codex" }, prompt: "Hello" }, context)
        .pipe(Effect.exit)
      expect(Exit.isFailure(badAdvisor)).toBe(true)
      expect((yield* sessions.list()).map((session) => session.id)).toEqual([caller.id])
      expect(prompts).toEqual([])
    }),
  )

  it.instance(
    "rejects subagent and hidden targets before asking for permission, while allowing mode=all agents",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const caller = yield* sessions.create()
        const { context, prompts, permissions } = capture(caller.id)
        const tool = yield* (yield* SessionLaunchTool).init()

        for (const agentName of ["explore", "general", "coder"]) {
          const exit = yield* tool
            .execute({ target: { kind: "opencode", agent: agentName }, prompt: "Implement feature" }, context)
            .pipe(Effect.exit)
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) expect(String(Cause.squash(exit.cause))).toContain("is a subagent")
        }

        for (const hiddenAgent of ["compaction", "math-orchestrator"]) {
          const exit = yield* tool
            .execute({ target: { kind: "opencode", agent: hiddenAgent }, prompt: "Run internal agent" }, context)
            .pipe(Effect.exit)
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) expect(String(Cause.squash(exit.cause))).toContain("Unknown or hidden agent")
        }

        expect(permissions).toEqual([])
        expect((yield* sessions.list()).map((session) => session.id)).toEqual([caller.id])
        expect(prompts).toEqual([])

        const launched = yield* tool.execute(
          { target: { kind: "opencode", agent: "hybrid" }, prompt: "Work in hybrid mode" },
          context,
        )
        const created = yield* sessions.get(launched.metadata.session_id)
        expect(created.agent).toBe("hybrid")
        expect(permissions[0]?.patterns).toEqual(["opencode:hybrid"])
      }),
    {
      config: {
        agent: {
          coder: { mode: "subagent", description: "Code implementation subagent" },
          hybrid: { mode: "all", description: "Primary or subagent" },
        },
      },
    },
  )

  it.instance("carries over plan-mode edit denies when a plan-like caller launches a session", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const caller = yield* sessions.create()
      const { context } = capture(caller.id)
      const tool = yield* (yield* SessionLaunchTool).init()
      const result = yield* tool.execute(
        { target: { kind: "opencode", agent: "build" }, prompt: "Inspect only" },
        { ...context, agent: "plan" },
      )
      const created = yield* sessions.get(result.metadata.session_id)
      expect(created.permission).toContainEqual({ permission: "edit", pattern: "*", action: "deny" })
    }),
  )

  it.instance(
    "validates and persists OpenCode model variant on launch, and rejects unknown variants before asking",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const caller = yield* sessions.create()
        const { context, prompts, permissions } = capture(caller.id)
        const tool = yield* (yield* SessionLaunchTool).init()

        const badVariant = yield* tool
          .execute(
            {
              target: { kind: "opencode", agent: "build", model: "test/reasoning-model", variant: "ultra" },
              prompt: "Reason deeply",
            },
            context,
          )
          .pipe(Effect.exit)
        expect(Exit.isFailure(badVariant)).toBe(true)
        if (Exit.isFailure(badVariant)) {
          expect(String(Cause.squash(badVariant.cause))).toContain('Unknown variant "ultra"')
        }
        expect(permissions).toEqual([])
        expect((yield* sessions.list()).map((session) => session.id)).toEqual([caller.id])

        const launched = yield* tool.execute(
          {
            title: "Deep work",
            target: { kind: "opencode", agent: "build", model: "test/reasoning-model", variant: "high" },
            prompt: "Reason deeply",
          },
          context,
        )
        const created = yield* sessions.get(launched.metadata.session_id)
        expect(created.model).toEqual({
          providerID: "test",
          id: "reasoning-model",
          variant: "high",
        })
        expect(prompts).toEqual([
          {
            sessionID: created.id,
            agent: "build",
            model: { providerID: "test", modelID: "reasoning-model" },
            variant: "high",
            parts: [{ type: "text", text: "Reason deeply" }],
          },
        ])
      }),
    {
      config: {
        provider: {
          test: {
            npm: "@ai-sdk/openai-compatible",
            name: "Test",
            options: { baseURL: "http://127.0.0.1:1/v1", apiKey: "test-key" },
            models: {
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
