import * as Tool from "./tool"
import DESCRIPTION from "./task_interrupt.txt"
import { interruptSession, isDescendant } from "./session-interrupt"
import { BackgroundJob } from "@/background/job"
import { InstanceState } from "@/effect/instance-state"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import { SessionStatus } from "@/session/status"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import * as EffectLogger from "@opencode-ai/core/effect/logger"
import { Effect, Schema } from "effect"

const log = EffectLogger.create({ service: "tool.task_interrupt" })

export const Parameters = Schema.Struct({
  task_id: SessionID.annotate({ description: "The child task_id returned by task or task_list" }),
  reason: Schema.optional(Schema.String).annotate({
    description:
      "Why the current execution should stop. Send corrective instructions separately when resuming with task.",
  }),
})

export const TaskInterruptTool = Tool.define(
  "task_interrupt",
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const statuses = yield* SessionStatus.Service
    const background = yield* BackgroundJob.Service

    const run = Effect.fn("TaskInterruptTool.execute")(function* (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
    ) {
      yield* log.info("task interruption requested", {
        sessionID: ctx.sessionID,
        taskSessionID: params.task_id,
        reason: params.reason,
      })
      const task = yield* sessions.get(params.task_id)
      const allowed = task.id !== ctx.sessionID && (yield* isDescendant(sessions, ctx.sessionID, task))
      if (!allowed) {
        yield* log.warn("task interruption rejected unrelated session", {
          sessionID: ctx.sessionID,
          taskSessionID: task.id,
        })
        return yield* Effect.fail(
          new Error("task_id must identify a child task of the current session, not itself or an unrelated session"),
        )
      }

      const directory = yield* InstanceState.directory
      if (AppFileSystem.resolve(task.directory) !== AppFileSystem.resolve(directory)) {
        yield* log.warn("task interruption rejected workspace mismatch", {
          sessionID: ctx.sessionID,
          taskSessionID: task.id,
          directory,
          taskDirectory: task.directory,
        })
        return yield* Effect.fail(
          new Error(
            "The task belongs to another workspace. Stop it in its owning workspace; use math_worker_stop for detached math-workers.",
          ),
        )
      }

      yield* ctx.ask({
        permission: "task_interrupt",
        patterns: [task.id],
        always: ["*"],
        metadata: { task_id: task.id, reason: params.reason },
      })

      const ops = ctx.extra?.promptOps
      const fields = { sessionID: ctx.sessionID, taskSessionID: task.id }
      const interrupted = yield* interruptSession({
        id: task.id,
        statuses,
        background,
        cancel: ops?.cancel,
        missingOps: "TaskInterruptTool requires promptOps in ctx.extra",
        onCancel: Effect.gen(function* () {
          yield* ctx.metadata({ title: "Interrupting child task", metadata: { task_id: task.id } })
          yield* log.info("task interruption cancelling execution", fields)
        }),
        onState: (stage, state) => log.info(`task interruption ${stage}`, { ...fields, ...state }),
      })
      if (!interrupted) {
        return {
          title: "No local task execution to interrupt",
          metadata: { task_id: task.id, interrupted: false },
          output: `task_id: ${task.id}\ninterrupted: false\nNo active execution was found on this server. History is unchanged. If another server instance is running this task, stop it there before resuming.`,
        }
      }

      return {
        title: "Child task interrupted",
        metadata: { task_id: task.id, interrupted: true },
        output: [
          `task_id: ${task.id}`,
          "interrupted: true",
          "The current execution has stopped. Session history and existing file changes are preserved, not rolled back.",
          "Use task with this same task_id and a new prompt containing your corrections to continue in the same child session.",
          ...(params.reason ? [`reason: ${params.reason}`] : []),
        ].join("\n"),
      }
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)
