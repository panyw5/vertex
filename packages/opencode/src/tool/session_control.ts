import { Effect, Option, Schema, Stream } from "effect"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import * as EffectLogger from "@opencode-ai/core/effect/logger"
import { Agent } from "@/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Bus } from "@/bus"
import { InstanceState } from "@/effect/instance-state"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import { Provider } from "@/provider/provider"
import { Question } from "@/question"
import { QuestionID } from "@/question/schema"
import { effectiveRules } from "@/session/context-access"
import { makeExternalSessions } from "@/session/external"
import { SessionInput } from "@/session/input"
import { MessageV2 } from "@/session/message-v2"
import { SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { abortable } from "@/util/file-bounds"
import { interruptSession, isDescendant } from "./session-interrupt"
import { resolveOpenCodeModel, type ResolvedOpenCodeModel } from "./session-model"
import * as Tool from "./tool"
import DESCRIPTION from "./session_control.txt"

const id = "session_control"
const log = EffectLogger.create({ service: "tool.session_control" })
export const Parameters = Schema.Struct({
  session_id: SessionID,
  action: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("status") }),
    Schema.Struct({
      kind: Schema.Literal("wait"),
      until: Schema.optional(Schema.Literals(["idle", "attention"])),
      timeout_ms: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(600_000))),
    }),
    Schema.Struct({ kind: Schema.Literal("interrupt"), reason: Schema.optional(Schema.String) }),
    Schema.Struct({
      kind: Schema.Literal("send"),
      prompt: Schema.String.check(Schema.isMinLength(1)),
      mode: Schema.optional(Schema.Literals(["queue", "interrupt"])),
      model: Schema.optional(Schema.String.check(Schema.isMinLength(1))).annotate({
        description:
          "Optional model override. Use provider/model for native OpenCode sessions, or an advertised model ID for ACP sessions.",
      }),
      variant: Schema.optional(Schema.String.check(Schema.isMinLength(1))).annotate({
        description:
          "Optional reasoning or thinking intensity variant for native OpenCode sessions, for example low, medium, or high.",
      }),
    }),
    Schema.Struct({
      kind: Schema.Literal("reply_permission"),
      request_id: PermissionID,
      reply: Schema.Literals(["once", "reject"]),
      message: Schema.optional(Schema.String),
    }),
    Schema.Struct({
      kind: Schema.Literal("reply_question"),
      request_id: QuestionID,
      answers: Schema.optional(Schema.Array(Question.Answer)),
      reject: Schema.optional(Schema.Boolean),
    }),
  ]).annotate({ discriminator: "kind" }),
})

function result(title: string, metadata: Record<string, unknown>): Tool.ExecuteResult {
  return { title, metadata, data: metadata, output: JSON.stringify(metadata, null, 2) }
}

export const SessionControlTool = Tool.define(
  id,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const statuses = yield* SessionStatus.Service
    const background = yield* BackgroundJob.Service
    const permissions = yield* Permission.Service
    const provider = yield* Provider.Service
    const questions = yield* Question.Service
    const agents = yield* Agent.Service
    const inbox = yield* SessionInput.Service
    const bus = yield* Bus.Service
    const external = makeExternalSessions(sessions, statuses)

    const pending = (sessionID: SessionID) =>
      Effect.gen(function* () {
        const permission = (yield* permissions.list()).filter((item) => item.sessionID === sessionID)
        const question = (yield* questions.list()).filter((item) => item.sessionID === sessionID)
        return { permission, question }
      })

    const snapshot = Effect.fn("SessionControlTool.snapshot")(function* (target: Session.Info) {
      const status = yield* statuses.get(target.id)
      const { permission, question } = yield* pending(target.id)
      const page = yield* MessageV2.page({ sessionID: target.id, limit: 1 })
      return {
        session_id: target.id,
        status,
        last_message_id: page.items[0]?.info.id ?? null,
        external: target.external?.advisor,
        channel: target.channel?.kind,
        pending_permissions: permission.map(({ id, permission, patterns, requires }) => ({
          id,
          permission,
          patterns,
          requires,
        })),
        pending_questions: question.map(({ id, questions }) => ({
          id,
          questions: questions.map(({ question }) => question),
        })),
      }
    })

    const waitFor = Effect.fn("SessionControlTool.waitFor")(function* (
      sessionID: SessionID,
      until: "idle" | "attention",
    ) {
      // Subscribe before inspecting current state: a transition during the reads is buffered.
      const status = (yield* bus.subscribe(SessionStatus.Event.Status)).pipe(
        Stream.filter(({ properties }) => properties.sessionID === sessionID && properties.status.type === "idle"),
        Stream.map(() => "idle" as const),
      )
      const events =
        until === "idle"
          ? status
          : Stream.merge(
              status,
              Stream.merge(
                (yield* bus.subscribe(Permission.Event.Asked)).pipe(
                  Stream.filter(({ properties }) => properties.sessionID === sessionID),
                  Stream.map(() => "permission" as const),
                ),
                (yield* bus.subscribe(Question.Event.Asked)).pipe(
                  Stream.filter(({ properties }) => properties.sessionID === sessionID),
                  Stream.map(() => "question" as const),
                ),
              ),
            )
      if ((yield* statuses.get(sessionID)).type === "idle") return "idle"
      if (until === "attention") {
        const { permission, question } = yield* pending(sessionID)
        if (permission.length) return "permission"
        if (question.length) return "question"
      }
      return Option.getOrUndefined(yield* Stream.runHead(events))
    })

    const execute = Effect.fn("SessionControlTool.execute")(function* (
      { session_id, action }: typeof Parameters.Type,
      ctx: Tool.Context,
    ) {
      const fields = { callerSessionID: ctx.sessionID, targetSessionID: session_id, action: action.kind }
      const denied = (message: string) =>
        log.warn(message, fields).pipe(Effect.andThen(Effect.fail(new Error(message))))
      yield* log.info("session control requested", fields)
      const target = yield* sessions.get(session_id)
      if (target.id === ctx.sessionID) return yield* denied("Cannot control the current session")
      const caller = yield* sessions.get(ctx.sessionID)
      if (yield* isDescendant(sessions, target.id, caller)) return yield* denied("Cannot control an ancestor session")
      const directory = yield* InstanceState.directory
      if (AppFileSystem.resolve(target.directory) !== AppFileSystem.resolve(directory)) {
        return yield* denied("The target session belongs to another workspace")
      }

      let nativeModel: ResolvedOpenCodeModel | undefined
      let acpModel: string | undefined
      if (action.kind === "send") {
        if (!action.prompt.trim() || action.model?.trim() === "" || action.variant?.trim() === "") {
          return yield* denied("prompt, model, and variant must not be blank when provided")
        }
        const hasModelOverride = action.model !== undefined || action.variant !== undefined
        if (hasModelOverride) {
          if (target.external) {
            return yield* denied("External consultation sessions do not support overriding model or variant")
          }
          if (target.channel?.kind === "cli") {
            return yield* denied("CLI channel sessions do not support overriding model or variant after launch")
          }
          if (target.channel?.kind === "acp") {
            if (action.variant !== undefined) {
              return yield* denied("variant is only supported for native OpenCode sessions")
            }
            acpModel = action.model!.trim()
          } else {
            const latestUser = yield* sessions
              .findMessage(target.id, (item) => item.info.role === "user")
              .pipe(Effect.orDie)
            const fallback = target.model
              ? {
                  providerID: target.model.providerID,
                  modelID: target.model.id,
                  ...(target.model.variant && target.model.variant !== "default"
                    ? { variant: target.model.variant }
                    : {}),
                }
              : Option.isSome(latestUser) && latestUser.value.info.role === "user"
                ? latestUser.value.info.model
                : undefined
            nativeModel = yield* resolveOpenCodeModel({
              provider,
              model: action.model,
              variant: action.variant,
              fallback,
              allowDefaultFallback: true,
            })
          }
          yield* log.info("session control send model override validated", {
            ...fields,
            acpModel,
            nativeModel,
          })
        }
      }

      const controlled =
        target.controller?.sessionID === caller.id || (yield* isDescendant(sessions, caller.id, target))
      const pattern = `${action.kind}:${target.id}`
      yield* log.info("checking session control permission", { ...fields, controlled })
      yield* ctx.ask({
        permission: id,
        patterns: [pattern],
        always: [controlled ? `${action.kind}:*` : pattern],
        metadata: {
          session_id,
          action: action.kind,
          controlled,
          ...(action.kind === "send" && action.model ? { model: action.model.trim() } : {}),
          ...(action.kind === "send" && action.variant ? { variant: action.variant.trim() } : {}),
        },
        ...(!controlled && { confirmation: "exact" }),
      })
      yield* log.info("session control authorized", { ...fields, controlled })

      const ops = ctx.extra?.promptOps
      const interrupt = () =>
        interruptSession({
          id: target.id,
          statuses,
          background,
          cancel: ops?.cancel,
          missingOps: "session_control requires a prompt runner to interrupt this session",
          onCancel: log.info("cancelling target execution", fields),
          onState: (stage, state) => log.info(stage, { ...fields, ...state }),
        })

      switch (action.kind) {
        case "status":
          return result("Session status", yield* snapshot(target))
        case "wait": {
          const until = action.until ?? "attention"
          const event = yield* waitFor(target.id, until).pipe(
            Effect.scoped,
            Effect.timeoutOption(action.timeout_ms ?? 60_000),
          )
          const timed_out = Option.isNone(event)
          yield* log.info("session control wait completed", { ...fields, until, timed_out })
          return result("Session wait", {
            ...(yield* snapshot(target)),
            until,
            timed_out,
            reached: Option.getOrUndefined(event),
          })
        }
        case "interrupt": {
          yield* log.info("interrupting session", { ...fields, reason: action.reason, external: !!target.external })
          if (target.external) {
            const state = yield* external.control(target, "stop")
            return result("External stop requested", { session_id, ...state })
          }
          const interrupted = yield* interrupt()
          return result(interrupted ? "Session interrupted" : "No local execution to interrupt", {
            session_id,
            interrupted,
          })
        }
        case "send": {
          const mode = action.mode ?? "queue"
          const source = "session-control"
          // The renderer only shows injected text marked with a known kind, so
          // cross-session messages stay visible instead of silently disappearing.
          const metadata = { kind: "session-control-injection" as const, source, from: ctx.sessionID }
          const tagged = `[Message from session ${ctx.sessionID}]\n\n${action.prompt}`
          if (target.external) {
            yield* log.info("sending external intervention", fields)
            const state = yield* external.control(target, "message", tagged)
            return result("External message accepted", { session_id, ...state })
          }
          if (target.channel) {
            if (!ctx.launchPrompt) return yield* denied("session_control requires a channel prompt runner")
            if (acpModel && !ops?.updateChannelModel) {
              return yield* denied("session_control requires a channel model updater to override ACP models")
            }
            if (mode === "interrupt") yield* interrupt()
            if (acpModel) {
              yield* log.info("updating ACP channel model before send", {
                ...fields,
                channel: target.channel.kind,
                model: acpModel,
              })
              yield* ops!.updateChannelModel!(target.id, acpModel)
            }
            yield* log.info("scheduling channel prompt", { ...fields, channel: target.channel.kind, mode, model: acpModel })
            yield* ctx.launchPrompt({ sessionID: target.id, parts: [{ type: "text", text: tagged, metadata }] })
            return result("Channel prompt scheduled", {
              session_id,
              mode,
              channel: target.channel.kind,
              ...(acpModel ? { model: acpModel } : {}),
            })
          }
          if (!ops?.requestDrain)
            return yield* denied("session_control requires a prompt runner to drain queued inputs")
          if (mode === "interrupt") yield* interrupt()
          const input = yield* inbox.admit({
            id: `evt_session_control_${ctx.sessionID}_${ctx.callID ?? crypto.randomUUID()}_${target.id}`,
            sessionID: target.id,
            prompt: {
              text: action.prompt,
              metadata,
              ...(nativeModel ? { model: nativeModel } : {}),
            },
            source,
            delivery: "deferred",
          })
          yield* log.info("session input admitted; requesting drain", {
            ...fields,
            inputID: input.id,
            mode,
            model: nativeModel,
          })
          yield* ops.requestDrain(target.id, "explicit-drain")
          return result("Session input queued", {
            session_id,
            input_id: input.id,
            mode,
            ...(nativeModel
              ? {
                  model: `${nativeModel.providerID}/${nativeModel.modelID}`,
                  ...(nativeModel.variant ? { variant: nativeModel.variant } : {}),
                }
              : {}),
          })
        }
        case "reply_question": {
          const requestID = action.request_id
          if (!(yield* questions.list()).some((item) => item.id === requestID && item.sessionID === target.id)) {
            return yield* denied("Question request is not pending for the target session")
          }
          if (action.reject) yield* questions.reject(requestID)
          else {
            if (!action.answers) return yield* denied("answers is required unless reject is true")
            yield* questions.reply({ requestID, answers: action.answers })
          }
          yield* log.info("question request settled", { ...fields, requestID, rejected: !!action.reject })
          return result("Question request settled", { session_id, request_id: requestID, rejected: !!action.reject })
        }
        case "reply_permission": {
          const requestID = action.request_id
          const request = (yield* permissions.list()).find(
            (item) => item.id === requestID && item.sessionID === target.id,
          )
          if (!request) return yield* denied("Permission request is not pending for the target session")
          if (action.reply === "once") {
            const agentPermission = ctx.agentPermission ?? (yield* agents.get(ctx.agent))?.permission
            if (!agentPermission) return yield* denied(`Cannot resolve caller agent rules for ${ctx.agent}`)
            const check = Effect.gen(function* () {
              const rules = effectiveRules(agentPermission, yield* sessions.get(caller.id))
              let needsAsk = false
              for (const requirement of [request, ...(request.requires ?? [])]) {
                const actions = requirement.patterns.map(
                  (pattern) => Permission.evaluate(requirement.permission, pattern, rules).action,
                )
                if (actions.includes("deny"))
                  return yield* denied(`Caller rules deny permission ${requirement.permission}`)
                if (actions.includes("ask")) needsAsk = true
              }
              return needsAsk
            })
            if (yield* check) {
              yield* log.info("delegated permission needs user confirmation", {
                ...fields,
                requestID,
                permission: request.permission,
              })
              yield* ctx.ask({
                permission: request.permission,
                patterns: request.patterns,
                requires: request.requires,
                always: [],
                confirmation: "interactive",
                metadata: { delegatedFor: target.id, requestID },
              })
              yield* check // A rule may have been revoked while the prompt was open.
            }
          }
          yield* permissions
            .reply({
              requestID,
              reply: action.reply,
              ...(action.reply === "reject" && { message: action.message }),
            })
            .pipe(
              Effect.mapError(
                  () => new Error("Permission request is owned by another run or already settled"),
              ),
            )
          yield* log.info("permission request settled", {
            ...fields,
            requestID,
            reply: action.reply,
            approvedBy: action.reply === "once" ? ctx.sessionID : undefined,
          })
          return result("Permission request settled", { session_id, request_id: requestID, reply: action.reply })
        }
        default:
          return yield* denied("Unsupported session control action")
      }
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: typeof Parameters.Type, ctx: Tool.Context) =>
        abortable(execute(params, ctx), ctx.abort).pipe(Effect.orDie),
    }
  }),
)
