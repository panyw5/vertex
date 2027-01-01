import { Effect, Schema } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { AssistantID, AssistantWorkID } from "@/assistant/schema"
import { bySession } from "@/assistant/repository"
import { Session } from "@/session/session"
import type { AssistantService, AssistantError } from "@/assistant/service"
import * as Tool from "./tool"

const log = Log.create({ service: "assistant.tool" })
type Service = AssistantService.Service["Service"]
const run = <A>(ctx: Tool.Context, fn: (service: Service) => Effect.Effect<A, AssistantError>) =>
  Effect.gen(function* () {
    const { runtime } = yield* Effect.promise(() => import("@/assistant/service"))
    return yield* Effect.tryPromise({
      try: (signal) => runtime.runPromise(fn, { signal: AbortSignal.any([ctx.abort, signal]) }),
      catch: (error) => error,
    }).pipe(Effect.orDie)
  })

const output = (title: string, data: unknown) => ({ title, data, metadata: {}, output: JSON.stringify(data, null, 2) })
export function requireBrain(sessionID: Tool.Context["sessionID"]) {
  const row = bySession(sessionID)
  if (!row) throw new Error("This tool is only available to the current assistant brain session")
  return row.id
}
function brain<P extends Schema.Decoder<unknown>, A>(
  id: string,
  description: string,
  parameters: P,
  fn: (service: Service, owner: AssistantID, args: P["Type"], ctx: Tool.Context) => Effect.Effect<A, AssistantError>,
) {
  return Tool.define(
    id,
    Effect.succeed({
      description,
      parameters,
      execute: (args: P["Type"], ctx: Tool.Context) =>
        Effect.gen(function* () {
          const assistantID = requireBrain(ctx.sessionID)
          log.info("brain tool called", { tool: id, assistantID, sessionID: ctx.sessionID })
          const result = yield* run(ctx, (service) => fn(service, assistantID, args, ctx))
          return output(id, result)
        }),
    }),
  )
}
const workID = { workID: AssistantWorkID }
const pathInput = { path: Schema.String }
export const Dispatch = brain(
  "assistant_dispatch_session",
  "Dispatch a top-level ACP work session. User confirmation may be required.",
  Schema.Struct({ directory: Schema.String, task: Schema.String, notes: Schema.optional(Schema.String) }),
  (s, id, x, ctx) =>
    s.delegate(
      id,
      {
        directory: x.directory,
        task: x.notes ? `${x.task}\n\nNotes:\n${x.notes}` : x.task,
        sourceSessionID: ctx.sessionID,
      },
      "brain",
    ),
)
export const Status = brain(
  "assistant_work_status",
  "Read the status of this assistant's work.",
  Schema.Struct({ workID: Schema.optional(AssistantWorkID) }),
  (s, id, x) =>
    s.work(id).pipe(Effect.map((items) => (x.workID ? (items.find((w) => w.id === x.workID) ?? null) : items))),
)
export const FollowUp = brain(
  "assistant_follow_up",
  "Send a follow-up message to an existing work session.",
  Schema.Struct({ ...workID, message: Schema.String }),
  (s, id, x) => s.followUp(id, x.workID, x.message),
)
export const Cancel = brain(
  "assistant_cancel",
  "Cancel pending or running assistant work.",
  Schema.Struct(workID),
  (s, id, x) => s.cancel(id, x.workID),
)
export const List = brain("assistant_list", "List available assistants.", Schema.Struct({}), (s) => s.list())
export const MemoryRead = brain(
  "assistant_memory_read",
  "Read a text file from this assistant's memory repository.",
  Schema.Struct(pathInput),
  (s, id, x) => s.read(id, x.path),
)
export const MemoryWrite = brain(
  "assistant_memory_write",
  "Write a text file in this assistant's memory repository.",
  Schema.Struct({ ...pathInput, content: Schema.String }),
  (s, id, x, ctx) => s.write(id, x.path, x.content, ctx.sessionID),
)

export const Delegate = Tool.define(
  "assistant_delegate",
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const parameters = Schema.Struct({
      assistant: AssistantID,
      task: Schema.String,
      directory: Schema.optional(Schema.String),
    })
    return {
      description: "Delegate a task to the mentioned assistant by its ast_ ID. User confirmation may be required.",
      parameters,
      execute: (args: typeof parameters.Type, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const caller = yield* sessions.get(ctx.sessionID)
          log.info("delegate tool called", { assistantID: args.assistant, sessionID: ctx.sessionID })
          return output(
            "Delegate to assistant",
            yield* run(ctx, (service) =>
              service.delegate(args.assistant, {
                task: args.task,
                directory: args.directory ?? caller.directory,
                sourceSessionID: ctx.sessionID,
              }),
            ),
          )
        }).pipe(Effect.orDie),
    }
  }),
)
