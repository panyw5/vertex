import path from "path"
import { Effect, Fiber, Schema, Stream } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import * as Tool from "./tool"
import DESCRIPTION from "./opencode_consult.txt"
import { InstanceState } from "@/effect/instance-state"
import { assertExternalDirectoryEffect } from "./external-directory"
import { Config } from "@/config/config"
import { externalTurnFailure, pickModel, resolveExternalCli } from "./external-cli"
import { accountParameterDescription, withAccount } from "@/agent-backend/agent-profiles"
import { registerAdvisorIntervention } from "./advisor-intervention"
import { askConsult, ConsultModeSchema, frameConsult, type ConsultMode } from "./consult-permission"
import { attachExternalTranscript, type TranscriptItem } from "@/session/external"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "tool.opencode_consult" })

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const MAX_TIMEOUT_MS = 30 * 60 * 1000
const MIN_TIMEOUT_MS = 30 * 1000
const METADATA_THROTTLE_MS = 120
const MAX_TRANSCRIPT_ITEMS = 80
const MAX_TRANSCRIPT_TEXT = 8_000

const ENFORCEMENT = "preset"

function opencodeAgent(mode: ConsultMode) {
  return mode === "workspace-write" ? "build (--auto)" : "plan (read-only)"
}

export const Parameters = Schema.Struct({
  permission_mode: ConsultModeSchema,
  prompt: Schema.String.annotate({
    description:
      "Self-contained consultation prompt for local OpenCode. Include goal, absolute paths, constraints, and the exact form of answer you need. External OpenCode cannot see this conversation.",
  }),
  working_directory: Schema.optional(Schema.String).annotate({
    description:
      "Absolute directory external OpenCode should run in. Defaults to the current project directory. Must stay inside an allowed workspace path.",
  }),
  model: Schema.optional(Schema.String).annotate({
    description: "Optional OpenCode model override in provider/model format (passed to `opencode run --model`).",
  }),
  profile: Schema.optional(Schema.String).annotate({
    description: accountParameterDescription("opencode"),
  }),
  timeout_ms: Schema.optional(Schema.Number).annotate({
    description: `Timeout in milliseconds (default ${DEFAULT_TIMEOUT_MS}, max ${MAX_TIMEOUT_MS}).`,
  }),
})

export type OpencodeConsultParams = Schema.Schema.Type<typeof Parameters>

export type OpencodeExecBuildInput = {
  prompt: string
  workingDirectory: string
  mode?: ConsultMode
  model?: string
  sessionId?: string
}

export type OpencodeTranscriptItem = {
  id: string
  kind: "message" | "user" | "tool_use" | "tool_result" | "status" | "error" | "thinking"
  title?: string
  text?: string
  status?: string
}

export type OpencodeLiveState = {
  onTranscript?: (item: TranscriptItem) => void
  runSeq?: number
  sessionId?: string
  completed: boolean
  error?: string
  parts: Map<string, string>
  transcript: OpencodeTranscriptItem[]
  preview?: string
}

export function createOpencodeLiveState(sessionId?: string): OpencodeLiveState {
  return { sessionId, completed: false, parts: new Map(), transcript: [] }
}

function sharedArgs(input: { mode?: ConsultMode; model?: string }): string[] {
  const mode = input.mode ?? "read-only"
  const args = ["run", "--format", "json", "--standalone"]
  if (mode === "workspace-write") {
    args.push("--agent", "build", "--auto")
  } else {
    args.push("--agent", "plan")
  }
  if (input.model?.trim()) args.push("--model", input.model.trim())
  return args
}

/** Build argv for a one-shot `opencode run --format json` execution. */
export function buildOpencodeExecArgs(input: OpencodeExecBuildInput): string[] {
  const args = sharedArgs(input)
  if (input.sessionId) args.push("--session", input.sessionId)
  return [...args, "--", frameConsult(input.prompt, input.mode ?? "read-only")]
}

/** Build argv to continue an OpenCode session for an intervention follow-up. */
export function buildOpencodeResumeArgs(input: OpencodeExecBuildInput & { sessionId: string }): string[] {
  return [
    ...sharedArgs(input),
    "--session",
    input.sessionId,
    "--",
    frameConsult(input.prompt, input.mode ?? "read-only"),
  ]
}

export function resolveTimeoutMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(value)))
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

export function liveAnswer(state: OpencodeLiveState): string {
  return Array.from(state.parts.values())
    .filter((entry) => entry.length > 0)
    .join("\n\n")
}

export function applyOpencodeEvent(state: OpencodeLiveState, line: string) {
  const trimmed = line.trim()
  if (!trimmed) return
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return
  }
  const event = asRecord(parsed)
  if (!event) return

  const sid = asString(event.sessionID) ?? asString(event.session_id)
  if (sid && !state.sessionId) state.sessionId = sid

  const type = asString(event.type)
  if (type === "error") {
    const err = asRecord(event.error)
    const msg = asString(err?.message) ?? asString(event.error) ?? asString(event.message) ?? "OpenCode run failed"
    state.error = msg
    state.completed = false
    upsertTranscript(state, {
      id: `error:${Date.now()}`,
      kind: "error",
      title: "Error",
      text: msg,
      status: "error",
    })
    return
  }

  if (type === "text") {
    const part = asRecord(event.part)
    const content = asString(part?.text) ?? asString(event.text)
    if (content === undefined) return
    const key = asString(part?.id) ?? asString(part?.partID) ?? `text:${state.parts.size + 1}`
    state.parts.set(key, content)
    const answer = liveAnswer(state)
    if (answer.trim()) state.preview = answer.trim()
    upsertTranscript(state, {
      id: `message:${state.runSeq ?? 1}:${key}`,
      kind: "message",
      title: "Assistant",
      text: state.onTranscript ? content : clip(content, MAX_TRANSCRIPT_TEXT),
      status: "completed",
    })
    return
  }

  if (type === "tool_use") {
    const part = asRecord(event.part)
    const toolState = asRecord(part?.state)
    const id = asString(part?.id) ?? asString(part?.partID) ?? `tool:${Date.now()}`
    const toolName = asString(part?.tool) ?? "Tool"
    const statusRaw = asString(toolState?.status)
    const status = statusRaw === "error" ? "error" : statusRaw === "completed" ? "completed" : "running"
    const text = statusRaw === "error" ? asString(toolState?.error) : asString(toolState?.output)
    upsertTranscript(state, {
      id: `tool:${id}`,
      kind: "tool_use",
      title: toolName,
      text: text ? clip(text, MAX_TRANSCRIPT_TEXT) : undefined,
      status,
    })
    return
  }

  if (type === "step_finish") {
    const part = asRecord(event.part)
    const reason = asString(part?.reason)
    if (reason === "tool-calls") return
    if (reason === "error" || reason === "cancelled" || reason === "aborted") {
      state.error ??= `OpenCode turn ended: ${reason}`
      state.completed = false
      return
    }
    if (!state.error) state.completed = true
  }
}

function sanitizedEnv(override: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...process.env, ...override })) {
    if (value === undefined) continue
    env[key] = value
  }
  delete env.OPENCODE_SERVER_PASSWORD
  delete env.OPENCODE_CONFIG_CONTENT
  delete env.OPENCODE_EXTERNAL_AGENTS
  return env
}

export const OpencodeConsultTool = Tool.define(
  "opencode_consult",
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner
    const configs = yield* Config.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: OpencodeConsultParams, ctx: Tool.Context) => {
        let intervention: ReturnType<typeof registerAdvisorIntervention> | undefined
        return Effect.gen(function* () {
          const ins = yield* InstanceState.context
          const workingDirectory = resolveWorkingDirectory(params.working_directory, ins.directory)

          const agentConfig = (yield* configs.get()).external_agents?.opencode
          const runtime = withAccount("opencode", resolveExternalCli("opencode", agentConfig), params.profile)
          const bin = runtime.binary
          const model = pickModel(params.model, runtime.model)
          log.info(
            "runtime resolved advisor=opencode binary=" +
              bin +
              " home=" +
              runtime.home +
              " profile=" +
              runtime.profile.id,
          )

          const mode = params.permission_mode ?? "read-only"
          const agent = opencodeAgent(mode)
          yield* askConsult(ctx, "opencode", workingDirectory, mode, ENFORCEMENT, {
            model,
            agent,
            prompt_preview: params.prompt.slice(0, 200),
          })

          yield* assertExternalDirectoryEffect(ctx, workingDirectory, { kind: "directory" })

          const prompt = params.prompt.trim()
          if (!prompt) {
            throw new Error("prompt must be a non-empty string")
          }

          const timeoutMs = resolveTimeoutMs(params.timeout_ms)
          const args = buildOpencodeExecArgs({ prompt, workingDirectory, mode, model })

          const live = createOpencodeLiveState()
          attachExternalTranscript(ctx, live)
          let lastMetaAt = 0

          const publishMetadata = (force = false) =>
            Effect.gen(function* () {
              const now = Date.now()
              if (!force && now - lastMetaAt < METADATA_THROTTLE_MS) return
              lastMetaAt = now
              yield* ctx.metadata({
                title: live.preview
                  ? `OpenCode: ${clip(live.preview, 80).replace(/\s+/g, " ")}`
                  : "Running OpenCode",
                metadata: {
                  bin,
                  config_home: runtime.home,
                  working_directory: workingDirectory,
                  model,
                  timeout_ms: timeoutMs,
                  agent,
                  permission_mode: mode,
                  enforcement: ENFORCEMENT,
                  prompt,
                  session_id: live.sessionId,
                  preview: live.preview,
                  transcript: live.transcript.slice(),
                  intervention: intervention?.snapshot(),
                },
              })
            })

          intervention = ctx.callID
            ? registerAdvisorIntervention({
                sessionID: ctx.sessionID,
                callID: ctx.callID,
                advisor: "opencode",
                onChange: () => void Effect.runPromise(publishMetadata(true)),
              })
            : undefined

          yield* publishMetadata(true)

          log.info("starting opencode consult", {
            bin,
            cwd: workingDirectory,
            model,
            timeoutMs,
            mode,
            enforcement: ENFORCEMENT,
            argCount: args.length,
            promptLength: prompt.length,
          })

          const childEnv = sanitizedEnv(runtime.env)

          const runProcess = (runArgs: string[]) =>
            Effect.scoped(
              Effect.gen(function* () {
                live.error = undefined
                live.completed = false
                live.parts.clear()
                live.runSeq = (live.runSeq ?? 0) + 1
                const handle = yield* spawner.spawn(
                  ChildProcess.make(bin, runArgs, {
                    cwd: workingDirectory,
                    extendEnv: false,
                    env: childEnv,
                    stdin: "ignore",
                  }),
                )

                let stderr = ""
                let buffer = ""
                const stdoutFiber = yield* Effect.forkScoped(
                  Stream.runForEach(Stream.decodeText(handle.stdout), (chunk) =>
                    Effect.gen(function* () {
                      buffer += chunk
                      let newline = buffer.indexOf("\n")
                      while (newline >= 0) {
                        const line = buffer.slice(0, newline)
                        buffer = buffer.slice(newline + 1)
                        applyOpencodeEvent(live, line)
                        newline = buffer.indexOf("\n")
                      }
                      yield* publishMetadata()
                    }),
                  ),
                )
                const stderrFiber = yield* Effect.forkScoped(
                  Stream.runForEach(Stream.decodeText(handle.stderr), (chunk) =>
                    Effect.sync(() => {
                      stderr += chunk
                    }),
                  ),
                )

                const abort = Effect.callback<void>((resume) => {
                  if (ctx.abort.aborted) return resume(Effect.void)
                  const handler = () => resume(Effect.void)
                  ctx.abort.addEventListener("abort", handler, { once: true })
                  return Effect.sync(() => ctx.abort.removeEventListener("abort", handler))
                })

                const timeout = Effect.sleep(`${timeoutMs} millis`)

                const exit = yield* Effect.raceAll([
                  handle.exitCode.pipe(
                    Effect.map((code) => ({ kind: "exit" as const, code: Number(code) })),
                    Effect.orDie,
                  ),
                  abort.pipe(Effect.map(() => ({ kind: "abort" as const, code: null as number | null }))),
                  timeout.pipe(Effect.map(() => ({ kind: "timeout" as const, code: null as number | null }))),
                ])

                if (exit.kind === "abort" || exit.kind === "timeout") {
                  yield* handle.kill({ forceKillAfter: "3 seconds" }).pipe(Effect.orDie)
                }

                yield* Fiber.join(stdoutFiber).pipe(
                  Effect.timeout("10 seconds"),
                  Effect.orElseSucceed(() => void 0),
                )
                yield* Fiber.join(stderrFiber).pipe(
                  Effect.timeout("10 seconds"),
                  Effect.orElseSucceed(() => void 0),
                )

                if (buffer.trim()) applyOpencodeEvent(live, buffer)
                yield* publishMetadata(true)

                const answer = liveAnswer(live)
                log.info("opencode process finished", {
                  kind: exit.kind,
                  code: exit.code,
                  completed: live.completed,
                  answerLength: answer.length,
                  stderrLength: stderr.length,
                  stderrPreview: stripAnsi(stderr).trim().slice(0, 500),
                  sessionId: live.sessionId,
                })

                return { exit, answer, stderr }
              }),
            ).pipe(Effect.orDie)

          let result = yield* runProcess(args)
          if (result.exit.kind === "abort") {
            upsertTranscript(live, {
              id: `aborted:${Date.now()}`,
              kind: "status",
              title: "Stopped",
              text: "OpenCode consultation was aborted",
            })
            yield* publishMetadata(true)
            throw new Error("OpenCode consultation was aborted")
          }
          if (result.exit.kind === "timeout") {
            throw new Error(`OpenCode consultation timed out after ${timeoutMs}ms`)
          }

          const exitCode = result.exit.code
          const transcript = live.transcript
          const body = result.answer.trim()
          const failure = externalTurnFailure({
            advisor: "OpenCode",
            exitCode,
            completed: live.completed,
            error: live.error,
            answer: body,
            stderr: result.stderr,
          })
          log.info("turn validated advisor=opencode success=" + !failure + " exit=" + exitCode)
          if (failure) throw new Error(failure)
          let answer = body

          const started = intervention?.isActive() ?? false
          const activeIntervention = intervention
          while (started && activeIntervention?.isActive()) {
            const command = yield* Effect.promise(() => activeIntervention.wait(ctx.abort))
            if (command.type === "abort") throw new Error("OpenCode consultation was aborted")
            if (command.type !== "message") break
            if (!live.sessionId) {
              upsertTranscript(live, {
                id: `intervention-error:${Date.now()}`,
                kind: "error",
                title: "Error",
                text: "OpenCode did not report a session ID to resume",
                status: "error",
              })
              yield* publishMetadata(true)
              continue
            }
            upsertTranscript(live, {
              id: `intervention-user:${Date.now()}`,
              kind: "user",
              title: "User",
              text: command.message,
              status: "completed",
            })
            activeIntervention.setBusy(true)
            try {
              result = yield* runProcess(
                buildOpencodeResumeArgs({
                  sessionId: live.sessionId,
                  workingDirectory,
                  prompt: command.message,
                  mode,
                  model,
                }),
              )
            } finally {
              activeIntervention.setBusy(false)
              yield* publishMetadata(true)
            }
            if (result.exit.kind === "abort") throw new Error("OpenCode consultation was aborted")
            if (result.exit.kind === "timeout") throw new Error(`OpenCode consultation timed out after ${timeoutMs}ms`)
            const nextBody = result.answer.trim()
            const nextError = externalTurnFailure({
              advisor: "OpenCode",
              exitCode: result.exit.code,
              completed: live.completed,
              error: live.error,
              answer: nextBody,
              stderr: result.stderr,
            })
            log.info("followup validated advisor=opencode success=" + !nextError + " exit=" + result.exit.code)
            if (nextError) {
              upsertTranscript(live, {
                id: `intervention-error:${Date.now()}`,
                kind: "error",
                title: "Error",
                text: nextError,
                status: "error",
              })
              yield* publishMetadata(true)
              continue
            }
            answer = nextBody
            yield* publishMetadata(true)
          }

          intervention?.close()
          const header = [
            "<opencode_consult>",
            `agent: ${agent}`,
            `permission_mode: ${mode}`,
            `enforcement: ${ENFORCEMENT}`,
            `working_directory: ${workingDirectory}`,
            live.sessionId ? `session_id: ${live.sessionId}` : undefined,
            model ? `model: ${model}` : undefined,
            "</opencode_consult>",
          ]
            .filter(Boolean)
            .join("\n")
          return {
            title: "OpenCode execution",
            output: `${header}\n\n${answer}`,
            metadata: {
              agent,
              permission_mode: mode,
              enforcement: ENFORCEMENT,
              working_directory: workingDirectory,
              prompt,
              session_id: live.sessionId,
              config_home: runtime.home,
              model,
              exit_code: result.exit.code,
              preview: answer,
              transcript,
            },
          }
        }).pipe(Effect.ensuring(Effect.sync(() => intervention?.close())))
      },
    }
  }),
)

function upsertTranscript(state: OpencodeLiveState, item: OpencodeTranscriptItem) {
  state.onTranscript?.({ ...item, id: `${state.runSeq ?? 0}:${item.id}` })
  item = { ...item, text: item.text === undefined ? undefined : clip(item.text, MAX_TRANSCRIPT_TEXT) }
  const index = state.transcript.findIndex((entry) => entry.id === item.id)
  if (index >= 0) state.transcript[index] = { ...state.transcript[index], ...item }
  else {
    state.transcript.push(item)
    if (state.transcript.length > MAX_TRANSCRIPT_ITEMS)
      state.transcript.splice(0, state.transcript.length - MAX_TRANSCRIPT_ITEMS)
  }
}

function resolveWorkingDirectory(input: string | undefined, projectDirectory: string): string {
  if (!input?.trim()) return projectDirectory
  return path.isAbsolute(input) ? path.normalize(input) : path.resolve(projectDirectory, input)
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "")
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}...`
}
