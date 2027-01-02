import { Schema } from "effect"
import { Advisor } from "@/session/external-schema"
import { MessageID, SessionID } from "@/session/schema"

export const AssistantID = Schema.String.check(Schema.isPattern(/^ast_[0-9A-HJKMNP-TV-Z]{26}$/)).pipe(
  Schema.brand("AssistantID"),
)
export type AssistantID = typeof AssistantID.Type
export const AssistantWorkID = Schema.String.check(Schema.isPattern(/^awk_[0-9A-HJKMNP-TV-Z]{26}$/)).pipe(
  Schema.brand("AssistantWorkID"),
)
export type AssistantWorkID = typeof AssistantWorkID.Type

export const Binding = Schema.Struct({
  advisor: Advisor,
  profileID: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  reasoning: Schema.optional(Schema.String),
}).annotate({ identifier: "AssistantBinding" })
export type Binding = typeof Binding.Type

export const Settings = Schema.Struct({
  handoffBudget: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 512_000 })),
  maxConcurrent: Schema.Int.check(Schema.isGreaterThan(0)),
  confirmDispatch: Schema.Boolean,
  notify: Schema.Boolean,
  mute: Schema.Boolean,
  hidden: Schema.Boolean,
})
export type Settings = typeof Settings.Type
export const defaults: Settings = {
  handoffBudget: 32_000,
  maxConcurrent: 3,
  confirmDispatch: true,
  notify: true,
  mute: false,
  hidden: false,
}
const name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40))
const instructions = Schema.String.check(Schema.isMaxLength(20_000))
const time = Schema.Struct({ created: Schema.Number, updated: Schema.Number })
export const Assistant = Schema.Struct({
  id: AssistantID,
  name,
  primary: Schema.Boolean,
  directory: Schema.String,
  avatar: Schema.optional(Schema.Json),
  brain: Schema.optional(Binding),
  work: Schema.optional(Binding),
  standingInstructions: instructions,
  settings: Settings,
  currentSessionID: Schema.optional(SessionID),
  generation: Schema.Int,
  status: Schema.Literals(["unconfigured", "idle", "replying", "waiting"]),
  time,
}).annotate({ identifier: "Assistant" })
export type Assistant = typeof Assistant.Type
export const AssistantEvent = Schema.Struct({
  id: Schema.String,
  assistantID: AssistantID,
  seq: Schema.Int,
  kind: Schema.Literals(["message", "session_boundary", "work", "memory", "notice"]),
  sessionID: Schema.optional(SessionID),
  messageID: Schema.optional(MessageID),
  data: Schema.Json,
  time: Schema.Struct({ created: Schema.Number }),
}).annotate({ identifier: "AssistantEvent" })
export type AssistantEvent = typeof AssistantEvent.Type
export const AssistantWork = Schema.Struct({
  id: AssistantWorkID,
  assistantID: AssistantID,
  kind: Schema.Literal("session"),
  directory: Schema.String,
  sessionID: Schema.optional(SessionID),
  task: Schema.String,
  status: Schema.Literals(["waiting_confirm", "queued", "running", "done", "failed", "canceled"]),
  source: Schema.Literals(["brain", "mention", "user"]),
  sourceSessionID: Schema.optional(SessionID),
  idempotencyKey: Schema.optional(Schema.String),
  result: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  time,
}).annotate({ identifier: "AssistantWork" })
export type AssistantWork = typeof AssistantWork.Type

export const CreateInput = Schema.Struct({
  name,
  primary: Schema.optional(Schema.Boolean),
  persona: Schema.optional(Schema.String),
  brain: Schema.optional(Binding),
  work: Schema.optional(Schema.Union([Binding, Schema.Literal("same-as-brain")])),
})
export const UpdateInput = Schema.Struct({
  name: Schema.optional(name),
  avatar: Schema.optional(Schema.Json),
  brain: Schema.optional(Schema.NullOr(Binding)),
  work: Schema.optional(Schema.NullOr(Binding)),
  standingInstructions: Schema.optional(instructions),
  settings: Schema.optional(
    Schema.Struct({
      handoffBudget: Schema.optional(Settings.fields.handoffBudget),
      maxConcurrent: Schema.optional(Settings.fields.maxConcurrent),
      confirmDispatch: Schema.optional(Schema.Boolean),
      notify: Schema.optional(Schema.Boolean),
      mute: Schema.optional(Schema.Boolean),
      hidden: Schema.optional(Schema.Boolean),
    }),
  ),
})
export const DelegateInput = Schema.Struct({
  task: Schema.String,
  directory: Schema.String,
  sourceSessionID: Schema.optional(SessionID),
})
export const MemoryKind = Schema.Literals(["persona", "rules", "user", "memory-index", "memory", "skill"])
export const MemoryFile = Schema.Struct({ path: Schema.String, content: Schema.String })
export const MemoryListing = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      kind: MemoryKind,
      size: Schema.Int,
      updated: Schema.Number,
    }),
  ),
})
