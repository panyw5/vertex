import * as fs from "node:fs/promises"
import path from "node:path"
import { Cause, Context, Effect, Exit, Fiber, Layer, Schema, Scope, Semaphore } from "effect"
import { ulid } from "ulid"
import * as Log from "@opencode-ai/core/util/log"
import { Global } from "@/global"
import { Config } from "@/config/config"
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { LocationLifecycle } from "@/project/location-lifecycle"
import { InstanceLayer } from "@/project/instance-layer"
import * as RunMonitor from "@/session/run-monitor"
import { BackgroundJob } from "@/background/job"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { Session } from "@/session/session"
import { SessionPrompt, type PromptInput } from "@/session/prompt"
import { MessageID, type SessionID } from "@/session/schema"
import { makeRuntime } from "@/effect/run-service"
import { resolveAdvisorConfig } from "@/tool/external-cli"
import { AcpChannelError } from "@/agent-backend/channel-error"
import { Event, publish } from "./event"
import * as Memory from "./memory"
import * as Store from "./repository"
import {
  AssistantID,
  AssistantWorkID,
  defaults,
  type Assistant,
  type AssistantEvent,
  type AssistantWork,
  type Binding,
  type CreateInput,
  type DelegateInput,
  type UpdateInput,
} from "./schema"

const log = Log.create({ service: "assistant.service" })
export class AssistantError extends Schema.TaggedErrorClass<AssistantError>()("AssistantError", {
  code: Schema.Literals([400, 404, 409]),
  message: Schema.String,
}) {}
const bad = (message: string) => new AssistantError({ code: 400, message })
const missing = (message: string) => new AssistantError({ code: 404, message })
const conflict = (message: string) => new AssistantError({ code: 409, message })
const io = <A>(fn: () => Promise<A>) =>
  Effect.tryPromise({
    try: fn,
    catch: (error) =>
      Memory.missing(error)
        ? missing("File or directory not found")
        : bad(error instanceof Memory.InvalidPath ? error.message : "Assistant filesystem operation failed"),
  })
type Row = NonNullable<ReturnType<typeof Store.get>>
const getRow = Effect.fn("Assistant.getRow")(function* (id: AssistantID) {
  return Store.get(id) ?? (yield* missing("Assistant not found"))
})
const append = (
  assistantID: AssistantID,
  kind: AssistantEvent["kind"],
  data: AssistantEvent["data"],
  sessionID?: SessionID,
  messageID?: MessageID,
) => {
  const event = Store.append({ assistantID, kind, data, sessionID, messageID })
  publish(Event.Timeline, { assistantID, event })
}
const terminal = new Set<AssistantWork["status"]>(["done", "failed", "canceled"])
const msg = (text: string) => [{ type: "text" as const, text }]

const make = Effect.gen(function* () {
  const config = yield* Config.Service
  const sessions = yield* Session.Service
  const prompts = yield* SessionPrompt.Service
  const lifecycle = yield* LocationLifecycle.Service
  const scope = yield* Scope.Scope
  const mutations = yield* Semaphore.make(1)
  const brain = new Map<
    AssistantID,
    {
      queue: Array<{ sessionID: SessionID; messageID: MessageID; parts: PromptInput["parts"] }>
      fiber?: Fiber.Fiber<void, never>
      stopping?: boolean
    }
  >()
  const workFibers = new Map<AssistantWorkID, Fiber.Fiber<void, never>>()
  const workSessions = new Map<string, { work: AssistantWork; failed: boolean }>()
  const resumeLost = new Set<SessionID>()
  const waiting = new Map<string, Set<string>>()
  const status = (row: Row): Assistant["status"] =>
    !row.brain
      ? "unconfigured"
      : row.current_session_id && waiting.get(row.current_session_id)?.size
        ? "waiting"
        : brain.get(row.id)?.fiber
          ? "replying"
          : "idle"
  const response = (row: Row) => Store.info(row, status(row))
  function updated(row: Row) {
    const assistant = response(row)
    publish(Event.Updated, { assistant })
    return assistant
  }
  function workUpdated(work: AssistantWork, reason: string) {
    log.info(`work ${reason}`, {
      assistantID: work.assistantID,
      workID: work.id,
      sessionID: work.sessionID,
      status: work.status,
    })
    publish(Event.WorkUpdated, { work })
    append(work.assistantID, "work", { workID: work.id, status: work.status }, work.sessionID)
    return work
  }
  const listen = ({ payload }: GlobalEvent) => {
    const p = payload?.properties
    if (!p || typeof p.sessionID !== "string") return
    const active = workSessions.get(p.sessionID)
    if (active && payload.type === "session.status") {
      log.info("work session status", {
        assistantID: active.work.assistantID,
        workID: active.work.id,
        sessionID: p.sessionID,
        status: p.status?.type,
      })
    }
    if (active && payload.type === "session.error") active.failed = true
    if (
      [
        "permission.asked",
        "question.asked",
        "permission.replied",
        "question.replied",
        "question.rejected",
        "session.status",
      ].includes(payload.type)
    ) {
      const row = Store.bySession(p.sessionID)
      if (!row) return
      if (payload.type.endsWith(".asked") && typeof p.id === "string") {
        const ids = waiting.get(p.sessionID) ?? new Set<string>()
        ids.add(p.id)
        waiting.set(p.sessionID, ids)
      } else if (payload.type === "session.status") {
        if (p.status?.type === "idle") waiting.delete(p.sessionID)
      } else waiting.get(p.sessionID)?.delete(p.requestID)
      updated(row)
    }
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => GlobalBus.on("event", listen)),
    () =>
      Effect.sync(() => {
        GlobalBus.off("event", listen)
      }),
  )

  const inDirectory = <A, E>(directory: string, effect: Effect.Effect<A, E>) =>
    lifecycle
      .provide({ directory, purpose: "session-run" }, effect)
      .pipe(
        Effect.mapError((error) =>
          error instanceof LocationLifecycle.LocationUnavailable ||
          error instanceof LocationLifecycle.LocationDeleting ||
          error instanceof LocationLifecycle.LocationDeleted
            ? bad("Session directory unavailable")
            : error,
        ),
      )
  const validate = Effect.fn("Assistant.validateBinding")(function* (binding?: Binding | null) {
    if (!binding) return
    const info = yield* config.getGlobal()
    if (
      info.agent_backends?.[binding.advisor]?.type !== "acp" ||
      resolveAdvisorConfig(binding.advisor, info)?.enabled === false
    )
      yield* bad(`${binding.advisor} is not enabled for ACP`)
  })
  const createSession = (directory: string, title: string, binding: Binding) =>
    inDirectory(directory, sessions.create({ title, channel: { kind: "acp", ...binding } }))

  const start = Effect.fn("Assistant.startBrain")(function* (row: Row, reason: string) {
    if (!row.brain) return yield* bad("Assistant brain is not configured")
    yield* validate(row.brain)
    const session = yield* createSession(row.directory, row.name, row.brain)
    const next = Store.begin(row, session.id, row.brain, reason)
    append(row.id, "session_boundary", { generation: next.generation, reason }, session.id)
    log.info("brain session started", {
      assistantID: row.id,
      sessionID: session.id,
      generation: next.generation,
      reason,
    })
    updated(next)
    return next
  })
  const stop = Effect.fn("Assistant.stopBrain")(function* (row: Row, reason: string) {
    const state = brain.get(row.id)
    if (state) {
      state.stopping = true
      state.queue.length = 0
    }
    if (row.current_session_id) {
      const sid = row.current_session_id
      yield* inDirectory(row.directory, prompts.cancel(sid)).pipe(Effect.ignore)
      waiting.delete(sid)
      log.info("brain session stopped", { assistantID: row.id, sessionID: sid, reason })
    }
    if (state?.fiber) yield* Fiber.interrupt(state.fiber)
    brain.delete(row.id)
  })
  const end = Effect.fn("Assistant.endBrain")(function* (row: Row, reason: string) {
    yield* stop(row, reason)
    if (row.current_session_id) resumeLost.delete(row.current_session_id)
    log.info("brain generation ended", {
      assistantID: row.id,
      sessionID: row.current_session_id,
      generation: row.generation,
      reason,
    })
    return Store.end(row, reason)
  })
  const ensure = Effect.fn("Assistant.ensureBrain")(function* (row: Row) {
    if (row.current_session_id) {
      const existing = yield* sessions.get(row.current_session_id).pipe(Effect.option)
      if (
        existing._tag === "Some" &&
        existing.value.channel?.kind === "acp" &&
        (!resumeLost.has(row.current_session_id) || brain.has(row.id))
      )
        return row
    }
    return yield* start(
      row.generation ? yield* end(row, "resume-impossible") : row,
      row.generation ? "resume-impossible" : "initial",
    )
  })

  const handoff = Effect.fn("Assistant.handoff")(function* (row: Row) {
    const read = (dir: string, file: string) =>
      io(() => Memory.read(dir, file)).pipe(
        Effect.map((x) => x.content),
        Effect.orElseSucceed(() => ""),
      )
    const soul = yield* read(row.directory, "SOUL.md")
    const rules = yield* read(row.directory, "AGENTS.md")
    const primary = row.is_primary ? row : Store.list().find((r) => r.is_primary)
    const user = primary ? yield* read(primary.directory, "USER.md") : ""
    const index = yield* read(row.directory, "MEMORY.md")
    const head = Buffer.from(index.split(/\r?\n/).slice(0, 200).join("\n"))
      .subarray(0, 25 * 1024)
      .toString("utf8")
      .replace(/\uFFFD$/, "")
    const open = Store.listWork(row.id)
      .filter((w) => !terminal.has(w.status))
      .slice(0, 12)
    return [
      "[Assistant handoff]",
      `SOUL.md\n${soul}`,
      `AGENTS.md\n${rules}`,
      `USER.md\n${row.is_primary ? user : user.slice(0, 4000)}`,
      `MEMORY.md\n${head}`,
      `Open work\n${open.map((w) => `${w.id} (${w.status}): ${w.task.slice(0, 160)}`).join("\n")}`,
      "[/Assistant handoff]",
    ]
      .join("\n\n")
      .slice(0, row.settings.handoffBudget)
  })

  const turn = Effect.fn("Assistant.brainTurn")(function* (
    row: Row,
    input: { sessionID: SessionID; messageID: MessageID; parts: PromptInput["parts"] },
  ) {
    const { sessionID, messageID } = input
    const before = (yield* sessions.get(sessionID)).channel?.acpSessionID
    const previous = yield* sessions.messages({ sessionID, limit: 1 })
    const parts = previous.length ? input.parts : [...msg(yield* handoff(row)), ...input.parts]
    log.info("brain prompt sent", { assistantID: row.id, sessionID, messageID })
    const outcome = yield* Effect.exit(inDirectory(row.directory, prompts.prompt({ sessionID, messageID, parts })))
    const after = (yield* sessions.get(sessionID)).channel?.acpSessionID
    const failure = Exit.isFailure(outcome) ? Cause.squash(outcome.cause) : undefined
    if (
      before &&
      ((after && after !== before) ||
        (failure instanceof AcpChannelError && failure.stage === "start" && failure.reason === "adapter_error"))
    ) {
      resumeLost.add(sessionID)
      append(row.id, "notice", { reason: "resume-impossible" }, sessionID)
    }
    const messages = yield* sessions.messages({ sessionID }).pipe(Effect.orElseSucceed(() => []))
    if (messages.some((m) => m.info.id === messageID)) append(row.id, "message", { role: "user" }, sessionID, messageID)
    for (const { info } of messages)
      if (info.role === "assistant" && info.parentID === messageID) {
        append(row.id, "message", { role: "assistant" }, sessionID, info.id)
      }
    if (Exit.isFailure(outcome)) append(row.id, "notice", { reason: "brain-turn-failed" }, sessionID)
  })

  const commit = Effect.fn("Assistant.commitMemory")(function* (row: Row, sessionID?: SessionID) {
    const hash = yield* Effect.promise(() => Memory.commit(row.directory, "Update assistant memory"))
    if (hash) append(row.id, "memory", { commit: hash }, sessionID)
  })
  const runBrain = Effect.fn("Assistant.runBrain")(function* (
    id: AssistantID,
    state: NonNullable<ReturnType<typeof brain.get>>,
  ) {
    while (!state.stopping) {
      const next = state.queue.shift()
      if (!next) return
      const row = Store.get(id)
      if (!row || row.current_session_id !== next.sessionID) continue
      yield* turn(row, next).pipe(
        Effect.catchCause(() =>
          Effect.sync(() => append(id, "notice", { reason: "brain-turn-failed" }, next.sessionID)),
        ),
        Effect.ensuring(commit(row, next.sessionID)),
      )
    }
  })

  const executeWork = Effect.fn("Assistant.executeWork")(function* (row: Row, work: AssistantWork) {
    if (!row.work) return yield* bad("Assistant work binding is not configured")
    yield* validate(row.work)
    const session = yield* createSession(work.directory, `${row.name}: work session`, row.work)
    const active = Store.setWork(work, { session_id: session.id })
    if (!active) return
    workUpdated(active, "session started")
    const text = [
      row.standing_instructions && `Standing instructions:\n${row.standing_instructions}`,
      `Task:\n${work.task}`,
    ]
      .filter(Boolean)
      .join("\n\n")
    const state = { work: active, failed: false }
    workSessions.set(session.id, state)
    const result = yield* inDirectory(work.directory, prompts.prompt({ sessionID: session.id, parts: msg(text) })).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          workSessions.delete(session.id)
        }),
      ),
    )
    if (state.failed || result.info.role !== "assistant" || result.info.error) return yield* bad("ACP work turn failed")
    return result.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
  })
  const pump = Effect.fn("Assistant.pump")(function* (id: AssistantID): Effect.fn.Return<void> {
    const row = Store.get(id)
    if (!row) return
    const all = Store.listWork(id)
    const available = row.settings.maxConcurrent - all.filter((w) => w.status === "running").length
    for (const item of all.filter((w) => w.status === "queued").slice(0, Math.max(0, available))) {
      const active = Store.setWork(item, { status: "running" })
      if (!active) continue
      workUpdated(active, "started")
      const fiber = yield* Effect.gen(function* () {
        const result = yield* Effect.exit(executeWork(row, active))
        const finished = Store.setWork(
          active,
          Exit.isSuccess(result)
            ? { status: "done", result: result.value }
            : { status: "failed", error: "Work session did not complete" },
        )
        if (finished) workUpdated(finished, "finished")
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            workFibers.delete(active.id)
          }),
        ),
        Effect.forkIn(scope, { startImmediately: false }),
      )
      workFibers.set(active.id, fiber)
      yield* Fiber.await(fiber).pipe(
        Effect.flatMap(() => pump(id)),
        Effect.forkIn(scope),
      )
    }
  })

  const getWork = Effect.fn("Assistant.getWork")(function* (id: AssistantID, workID: AssistantWorkID) {
    yield* getRow(id)
    return Store.getWork(id, workID) ?? (yield* missing("Assistant work not found"))
  })
  const cancel = Effect.fn("Assistant.cancelWork")(function* (id: AssistantID, workID: AssistantWorkID) {
    const work = yield* getWork(id, workID)
    if (terminal.has(work.status)) return work
    const canceled = Store.setWork(work, { status: "canceled" })
    if (!canceled) return yield* conflict("Work state changed")
    if (work.sessionID) yield* inDirectory(work.directory, prompts.cancel(work.sessionID)).pipe(Effect.ignore)
    const fiber = workFibers.get(workID)
    if (fiber) yield* Fiber.interrupt(fiber)
    workUpdated(canceled, "canceled")
    return canceled
  })

  return {
    list: () => Effect.sync(() => Store.list().map(response)),
    get: (id: AssistantID) => getRow(id).pipe(Effect.map(response)),
    create: (input: typeof CreateInput.Type) =>
      mutations.withPermit(
        Effect.gen(function* () {
          const primary = Store.list().find((row) => row.is_primary)
          if (input.primary ? primary : !primary)
            return yield* conflict(
              input.primary ? "A primary assistant already exists" : "Create the primary assistant first",
            )
          const binding = input.brain ?? (!input.primary ? (primary?.brain ?? undefined) : undefined)
          const work = input.work === "same-as-brain" ? binding : input.work
          yield* validate(binding)
          yield* validate(work)
          const id = AssistantID.make(ulidWithPrefix("ast"))
          const directory = path.join(Global.Path.data, "assistants", id)
          yield* io(() => Memory.init(directory, input.primary ?? false, input.persona))
          const row = Store.create({
            id,
            directory,
            name: input.name,
            is_primary: input.primary ?? false,
            brain: binding,
            work,
            standing_instructions: "",
            settings: defaults,
          })
          log.info("assistant created", { assistantID: id, primary: row.is_primary })
          return updated(row)
        }),
      ),
    update: (id: AssistantID, input: typeof UpdateInput.Type) =>
      mutations.withPermit(
        Effect.gen(function* () {
          const row = yield* getRow(id)
          yield* validate(input.brain)
          yield* validate(input.work)
          const changed = input.brain !== undefined && !sameBinding(row.brain, input.brain)
          if (changed && row.generation) yield* end(row, "binding-changed")
          const next = Store.update(id, {
            name: input.name,
            avatar: input.avatar,
            brain: input.brain,
            work: input.work,
            standing_instructions: input.standingInstructions,
            settings: input.settings ? { ...row.settings, ...input.settings } : undefined,
          })
          log.info("assistant updated", {
            assistantID: id,
            sessionID: next.current_session_id,
            bindingChanged: changed,
          })
          yield* pump(id)
          return changed && next.brain ? response(yield* start(next, "binding-changed")) : updated(next)
        }),
      ),
    remove: (id: AssistantID) =>
      mutations.withPermit(
        Effect.gen(function* () {
          const row = yield* getRow(id)
          if (row.is_primary && Store.list().some((x) => !x.is_primary))
            return yield* conflict("Remove work assistants before the primary")
          if (row.generation) yield* end(row, "deleted")
          for (const work of Store.listWork(id)) if (!terminal.has(work.status)) yield* cancel(id, work.id)
          Store.update(id, { archived_at: Date.now() })
          log.info("assistant deleted", { assistantID: id })
          publish(Event.Deleted, { id })
          return true
        }),
      ),
    timeline: (id: AssistantID, before?: number, limit?: number) =>
      getRow(id).pipe(Effect.map(() => Store.timeline(id, before, limit))),
    prompt: (id: AssistantID, parts: PromptInput["parts"]) =>
      mutations.withPermit(
        Effect.gen(function* () {
          if (!parts.length) return yield* bad("Prompt must contain at least one part")
          const row = yield* ensure(yield* getRow(id))
          const sessionID = row.current_session_id
          if (!sessionID) return yield* bad("Assistant brain session unavailable")
          const messageID = MessageID.ascending()
          const state = brain.get(id) ?? { queue: [] }
          brain.set(id, state)
          state.queue.push({ sessionID, messageID, parts })
          log.info("brain prompt queued", { assistantID: id, sessionID, messageID, depth: state.queue.length })
          if (!state.fiber) {
            state.fiber = yield* runBrain(id, state).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  brain.delete(id)
                  const latest = Store.get(id)
                  if (latest) updated(latest)
                }),
              ),
              Effect.forkIn(scope, { startImmediately: false }),
            )
            updated(row)
          }
          return { sessionID, messageID }
        }),
      ),
    stop: (id: AssistantID) =>
      mutations.withPermit(
        Effect.gen(function* () {
          updated(yield* getRow(id).pipe(Effect.tap((row) => stop(row, "user-stop"))))
          return true
        }),
      ),
    rotate: (id: AssistantID, reason = "manual") =>
      mutations.withPermit(
        Effect.gen(function* () {
          const row = yield* getRow(id)
          if (!row.brain) return yield* bad("Assistant brain is not configured")
          yield* validate(row.brain)
          log.info("brain rotating", { assistantID: id, sessionID: row.current_session_id, generation: row.generation })
          const label = reason.slice(0, 200) || "manual"
          return response(yield* start(row.generation ? yield* end(row, label) : row, label))
        }),
      ),
    memory: (id: AssistantID) => getRow(id).pipe(Effect.flatMap((row) => io(() => Memory.list(row.directory)))),
    read: (id: AssistantID, file: string) =>
      getRow(id).pipe(Effect.flatMap((row) => io(() => Memory.read(row.directory, file)))),
    write: (id: AssistantID, file: string, content: string, sessionID?: SessionID) =>
      Effect.gen(function* () {
        const row = yield* getRow(id)
        if (sessionID && row.current_session_id !== sessionID)
          return yield* conflict("Brain session is no longer current")
        const result = yield* io(() => Memory.write(row.directory, file, content))
        append(id, "memory", { path: file, action: "write" }, sessionID)
        if (!sessionID && !brain.has(id)) yield* commit(row)
        return result
      }),
    deleteFile: (id: AssistantID, file: string) =>
      Effect.gen(function* () {
        const row = yield* getRow(id)
        yield* io(() => Memory.remove(row.directory, file))
        append(id, "memory", { path: file, action: "delete" })
        if (!brain.has(id)) yield* commit(row)
        return true
      }),
    work: (id: AssistantID) => getRow(id).pipe(Effect.map(() => Store.listWork(id))),
    delegate: (
      id: AssistantID,
      input: typeof DelegateInput.Type,
      source: AssistantWork["source"] = input.sourceSessionID ? "mention" : "user",
    ) =>
      Effect.gen(function* () {
        const row = yield* getRow(id)
        if (source === "brain" && row.current_session_id !== input.sourceSessionID)
          return yield* conflict("Brain session is no longer current")
        if (!row.work) return yield* bad("Assistant work binding is not configured")
        if (!input.task.trim() || !path.isAbsolute(input.directory))
          return yield* bad("Task and absolute project directory required")
        yield* validate(row.work)
        const directory = yield* io(async () => {
          const dir = await fs.realpath(input.directory)
          if (!(await fs.stat(dir)).isDirectory()) throw new Memory.InvalidPath("Expected a project directory")
          return dir
        })
        const work = Store.createWork({
          id: AssistantWorkID.make(ulidWithPrefix("awk")),
          assistant_id: id,
          kind: "session",
          directory,
          task: input.task,
          status: row.settings.confirmDispatch ? "waiting_confirm" : "queued",
          source,
          source_session_id: input.sourceSessionID,
        })
        workUpdated(work, "created")
        if (work.status === "queued") yield* pump(id)
        return Store.getWork(id, work.id) ?? work
      }),
    confirm: (id: AssistantID, wid: AssistantWorkID) =>
      Effect.gen(function* () {
        const work = yield* getWork(id, wid)
        if (work.status !== "waiting_confirm") return yield* conflict("Work is not awaiting confirmation")
        const confirmed = Store.setWork(work, { status: "queued" })
        if (!confirmed) return yield* conflict("Work state changed")
        workUpdated(confirmed, "confirmed")
        yield* pump(id)
        return Store.getWork(id, wid) ?? confirmed
      }),
    cancel,
    followUp: (id: AssistantID, wid: AssistantWorkID, message: string) =>
      Effect.gen(function* () {
        const work = yield* getWork(id, wid)
        if (!work.sessionID || !["running", "done"].includes(work.status) || !message.trim())
          return yield* conflict("Work session cannot receive a follow-up")
        const sessionID = work.sessionID
        yield* inDirectory(work.directory, prompts.prompt({ sessionID, parts: msg(message) })).pipe(
          Effect.catchCause(() =>
            Effect.sync(() => append(id, "notice", { reason: "follow-up-failed", workID: wid }, sessionID)),
          ),
          Effect.forkIn(scope),
        )
        return work
      }),
  }
})

const ulidWithPrefix = (prefix: "ast" | "awk") => `${prefix}_${ulid()}`
const sameBinding = (a: Binding | null, b: Binding | null) =>
  a?.advisor === b?.advisor && a?.profileID === b?.profileID && a?.model === b?.model && a?.mode === b?.mode
export class Service extends Context.Service<Service, Effect.Success<typeof make>>()("@opencode/Assistant") {}
export const layer = Layer.effect(Service, make)
export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide([
      Config.defaultLayer,
      Session.defaultLayer,
      SessionPrompt.defaultLayer,
      LocationLifecycle.layer.pipe(Layer.provide(AppFileSystem.defaultLayer)),
    ]),
    Layer.provide([RunMonitor.defaultLayer, BackgroundJob.defaultLayer]),
    Layer.provide(InstanceLayer.layer),
  ),
)
export const runtime = makeRuntime(Service, defaultLayer)
export * as AssistantService from "./service"
