import { Effect, Schema } from "effect"
import * as EffectLogger from "@opencode-ai/core/effect/logger"
import { Agent } from "@/agent/agent"
import { isPlanPrimaryAgent } from "@/agent/subagent-permissions"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { Advisor } from "@/session/external-schema"
import { cliAdvisors } from "@/agent-backend/cli-protocol"
import { Session } from "@/session/session"
import { resolveAdvisorConfig } from "./external-cli"
import * as Tool from "./tool"
import DESCRIPTION from "./session_launch.txt"
import { LaunchDirectories } from "./external-directory"
import { resolveOpenCodeModel, type ResolvedOpenCodeModel } from "./session-model"

const id = "session_launch"
const log = EffectLogger.create({ service: "tool.session_launch" })
const NonEmpty = Schema.String.check(Schema.isMinLength(1))
const Parameters = Schema.Struct({
  title: Schema.optional(NonEmpty),
  prompt: NonEmpty,
  directories: Schema.optional(Schema.Array(NonEmpty)),
  target: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("opencode"),
      agent: NonEmpty,
      model: Schema.optional(NonEmpty).annotate({ description: "OpenCode model as provider/model" }),
      variant: Schema.optional(NonEmpty).annotate({
        description: "Optional model variant controlling reasoning or thinking intensity, for example low, medium, or high",
      }),
    }),
    Schema.Struct({
      kind: Schema.Literal("cli"),
      advisor: Schema.Literals(cliAdvisors),
      model: Schema.optional(NonEmpty),
    }),
    Schema.Struct({
      kind: Schema.Literal("acp"),
      advisor: Advisor,
      model: Schema.optional(NonEmpty).annotate({ description: "Exact model ID advertised by the ACP adapter" }),
    }),
  ]).annotate({ discriminator: "kind" }),
})

export const SessionLaunchTool = Tool.define(
  id,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const agents = yield* Agent.Service
    const provider = yield* Provider.Service
    const config = yield* Config.Service

    const execute = Effect.fn("SessionLaunchTool.execute")(function* (
      { target, title, prompt, directories }: typeof Parameters.Type,
      ctx: Tool.Context,
    ) {
      const fields = {
        callerSessionID: ctx.sessionID,
        callerAgent: ctx.agent,
        targetKind: target.kind,
        targetName: target.kind === "opencode" ? target.agent : target.advisor,
      }
      yield* log.info("session launch requested", fields)
      if (!ctx.launchPrompt) return yield* Effect.fail(new Error("session_launch requires an OpenCode prompt runner"))
      if (
        !prompt.trim() ||
        title?.trim() === "" ||
        target.model?.trim() === "" ||
        (target.kind === "opencode" && target.variant?.trim() === "")
      ) {
        return yield* Effect.fail(new Error("prompt, title, model, and variant must not be blank when provided"))
      }

      const caller = yield* sessions.get(ctx.sessionID)
      const scope = yield* LaunchDirectories(directories)

      let native: { agent: Agent.Info; model: ResolvedOpenCodeModel | undefined } | undefined
      if (target.kind === "opencode") {
        const agent = yield* agents.get(target.agent)
        if (!agent || agent.hidden) {
          yield* log.warn("session launch rejected: unknown or hidden agent", fields)
          return yield* Effect.fail(new Error(`Unknown or hidden agent: ${target.agent}`))
        }
        if (agent.mode === "subagent") {
          yield* log.warn("session launch rejected: subagent cannot be launched as top-level session", {
            ...fields,
            agentMode: agent.mode,
          })
          return yield* Effect.fail(
            new Error(
              `Agent "${target.agent}" is a subagent and cannot be launched as a top-level session; use task instead`,
            ),
          )
        }
        const model = yield* resolveOpenCodeModel({
          provider,
          model: target.model,
          variant: target.variant,
          fallback: agent.model,
          allowDefaultFallback: true,
          validateFallback: true,
        })
        native = { agent, model }
      } else {
        const info = yield* config.get()
        if (target.kind === "acp" && info.agent_backends?.[target.advisor]?.type !== "acp") {
          yield* log.warn("session launch rejected: advisor not configured for ACP", fields)
          return yield* Effect.fail(new Error(`${target.advisor} is not configured for ACP`))
        }
        if (resolveAdvisorConfig(target.advisor, info)?.enabled === false) {
          yield* log.warn("session launch rejected: advisor integration disabled", fields)
          return yield* Effect.fail(new Error(`${target.advisor} integration is disabled`))
        }
      }
      yield* log.info("session launch target validated", {
        ...fields,
        agentMode: native?.agent.mode,
        directoriesCount: scope.directories.length,
      })

      const name = target.kind === "opencode" ? target.agent : target.advisor
      const pattern = `${target.kind}:${name}`
      yield* ctx.ask({
        permission: id,
        patterns: [pattern],
        always: [pattern],
        ...(scope.requires.length && { requires: scope.requires }),
        metadata: { target, title: title?.trim(), directory: caller.directory, directories: scope.directories },
      })
      yield* log.info("session launch authorized", fields)

      const callerAgent = yield* agents.get(ctx.agent).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
      const planEditDenies = isPlanPrimaryAgent(callerAgent)
        ? (callerAgent?.permission.filter((rule) => rule.action === "deny" && rule.permission === "edit") ?? [])
        : []
      const input = {
        controller: { sessionID: ctx.sessionID, via: "launch" as const },
        title: title?.trim(),
        workspaceID: caller.workspaceID ?? null,
        permission: [
          ...planEditDenies,
          ...(caller.permission?.filter((rule) => rule.action !== "allow") ?? []),
          ...scope.rules,
        ],
      }
      const parts = [{ type: "text" as const, text: prompt }]
      const start = ctx.launchPrompt
      const session = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          if (target.kind !== "opencode") {
            const created = yield* sessions.create({
              ...input,
              channel: { kind: target.kind, advisor: target.advisor, model: target.model },
            })
            yield* start({ sessionID: created.id, parts })
            return created
          }

          const { agent, model } = native!
          const created = yield* sessions.create({
            ...input,
            agent: agent.name,
            model: model && {
              id: model.modelID,
              providerID: model.providerID,
              ...(model.variant ? { variant: model.variant } : {}),
            },
          })
          yield* start({
            sessionID: created.id,
            parts,
            agent: agent.name,
            ...(model ? { model: { providerID: model.providerID, modelID: model.modelID } } : {}),
            ...(model?.variant ? { variant: model.variant } : {}),
          })
          return created
        }),
      )
      yield* log.info("session launch scheduled", { ...fields, sessionID: session.id })
      const result = {
        session_id: session.id,
        title: session.title,
        directory: session.directory,
        project_id: session.projectID,
        target,
        status: "scheduled" as const,
      }
      return {
        title: `Launched session: ${session.title}`,
        metadata: result,
        data: result,
        output: JSON.stringify(result, null, 2),
      }
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: typeof Parameters.Type, ctx: Tool.Context) => execute(params, ctx).pipe(Effect.orDie),
    }
  }),
)
