import { Cause, Effect, Exit, Option } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { AcpChannelError } from "@/agent-backend/channel-error"
import type { MessageV2 } from "@/session/message-v2"
import type { PromptInput } from "@/session/prompt"
import { MessageID, PartID, type SessionID } from "@/session/schema"
import type { Session } from "@/session/session"
import { Event, publish } from "./event"
import * as Memory from "./memory"
import * as Store from "./repository"
import type { AssistantEvent, AssistantID } from "./schema"

const log = Log.create({ service: "assistant.brain-prompt" })
const prefix = "[Assistant handoff]\n\nSOUL.md\n"
const handoffs = new Set<PartID>()
const preparing = new Set<SessionID>()
export const resumeLost = new Set<SessionID>()
type Row = NonNullable<ReturnType<typeof Store.get>>

export function append(
  assistantID: AssistantID,
  kind: AssistantEvent["kind"],
  data: AssistantEvent["data"],
  sessionID?: SessionID,
  messageID?: MessageID,
) {
  const event = Store.append({ assistantID, kind, data, sessionID, messageID })
  publish(Event.Timeline, { assistantID, event })
}

// ACP forwards ordinary text and drops synthetic text. Keep the transport input
// unchanged, but mark this server-issued part synthetic at the persistence boundary,
// before the first event reaches the timeline or an optimistic message is reconciled.
export function projectPart<T extends MessageV2.Part>(part: T): T {
  if (part.type !== "text" || !handoffs.has(part.id)) return part
  log.info("handoff persisted as synthetic", { sessionID: part.sessionID, messageID: part.messageID })
  return { ...part, synthetic: true }
}

export const hideLegacyHandoff = Effect.fn("Assistant.hideLegacyHandoff")(function* (
  sessions: Session.Interface,
  sessionID: SessionID,
) {
  const entry = yield* sessions.findMessage(sessionID, (msg) => {
    const first = msg.parts[0]
    return msg.info.role === "user" && first?.type === "text" && !first.synthetic && first.text.startsWith(prefix)
  }).pipe(Effect.orDie)
  if (Option.isNone(entry)) return
  const part = entry.value.parts[0]
  if (part?.type !== "text") return
  yield* sessions.updatePart({ ...part, synthetic: true })
  log.info("legacy handoff hidden", { sessionID, messageID: part.messageID })
})

async function handoff(row: Row) {
  const read = (dir: string, file: string) => Memory.read(dir, file).then((x) => x.content, () => "")
  const primary = row.is_primary ? row : Store.list().find((r) => r.is_primary)
  const [soul, rules, user, index] = await Promise.all([
    read(row.directory, "SOUL.md"),
    read(row.directory, "AGENTS.md"),
    primary ? read(primary.directory, "USER.md") : "",
    read(row.directory, "MEMORY.md"),
  ])
  const head = Buffer.from(index.split(/\r?\n/).slice(0, 200).join("\n"))
    .subarray(0, 25 * 1024)
    .toString("utf8")
    .replace(/\uFFFD$/, "")
  const open = Store.listWork(row.id).filter((w) => !["done", "failed", "canceled"].includes(w.status)).slice(0, 12)
  return [
    `${prefix}${soul}`,
    `AGENTS.md\n${rules}`,
    `USER.md\n${row.is_primary ? user : user.slice(0, 4000)}`,
    `MEMORY.md\n${head}`,
    `Open work\n${open.map((w) => `${w.id} (${w.status}): ${w.task.slice(0, 160)}`).join("\n")}`,
    "[/Assistant handoff]",
  ].join("\n").slice(0, row.settings.handoffBudget)
}

export function run<E, R>(
  sessions: Session.Interface,
  session: Session.Info,
  input: PromptInput,
  send: (input: PromptInput) => Effect.Effect<MessageV2.WithParts, E, R>,
) {
  return Effect.gen(function* () {
    const { sessionID } = input
    const row = Store.bySession(sessionID)
    if (!row || input.noReply) return yield* send(input)
    const messageID = input.messageID ?? MessageID.ascending()
    const fields = { assistantID: row.id, sessionID, messageID, generation: row.generation }
    let handoffID: PartID | undefined
    const prepare = !preparing.has(sessionID)
    if (prepare) preparing.add(sessionID)
    log.info("brain turn admitted", fields)
    return yield* Effect.gen(function* () {
      const prior = yield* sessions.messages({ sessionID, limit: 1 }).pipe(Effect.orDie)
      const first = prepare && !prior.length
      const text = first ? yield* Effect.promise(() => handoff(row)) : undefined
      const parts = text
        ? [{ id: (handoffID = PartID.ascending()), type: "text" as const, text }, ...input.parts]
        : input.parts
      if (handoffID) handoffs.add(handoffID)
      log.info(first ? "handoff prepared" : "handoff skipped", fields)
      const outcome = yield* Effect.exit(Effect.suspend(() => send({ ...input, messageID, parts })))
      const after = (yield* sessions.get(sessionID).pipe(Effect.option))
      const before = session.channel?.acpSessionID
      const next = Option.getOrUndefined(after)?.channel?.acpSessionID
      const failure = Exit.isFailure(outcome) ? Cause.squash(outcome.cause) : undefined
      if (before && ((next && next !== before) ||
        (failure instanceof AcpChannelError && failure.stage === "start" && failure.reason === "adapter_error"))) {
        resumeLost.add(sessionID)
        append(row.id, "notice", { reason: "resume-impossible" }, sessionID)
        log.warn("brain resume lost", fields)
      }
      const user = yield* sessions.findMessage(sessionID, (msg) => msg.info.id === messageID).pipe(Effect.orDie)
      if (Option.isSome(user)) append(row.id, "message", { role: "user" }, sessionID, messageID)
      const reply = Exit.isSuccess(outcome) && outcome.value.info.role === "assistant" ? outcome.value.info : undefined
      if (reply?.parentID === messageID) append(row.id, "message", { role: "assistant" }, sessionID, reply.id)
      if (Exit.isFailure(outcome) || reply?.error) append(row.id, "notice", { reason: "brain-turn-failed" }, sessionID)
      log.info("brain timeline recorded", { ...fields, reply: reply?.id, failed: Exit.isFailure(outcome) || !!reply?.error })
      return yield* outcome
    }).pipe(Effect.ensuring(Effect.gen(function* () {
      if (handoffID) handoffs.delete(handoffID)
      if (prepare) preparing.delete(sessionID)
      const hash = yield* Effect.promise(() => Memory.commit(row.directory, "Update assistant memory"))
      if (hash) append(row.id, "memory", { commit: hash }, sessionID)
      log.info("brain turn finalized", { ...fields, commit: hash ?? "unchanged" })
    })))
  })
}
