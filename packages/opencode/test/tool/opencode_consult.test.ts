import { describe, expect, test } from "bun:test"
import {
  applyOpencodeEvent,
  buildOpencodeExecArgs,
  buildOpencodeResumeArgs,
  createOpencodeLiveState,
  liveAnswer,
  resolveTimeoutMs,
} from "../../src/tool/opencode_consult"

describe("opencode_consult", () => {
  test("builds exec and resume argv for read-only and workspace-write modes", () => {
    const ro = buildOpencodeExecArgs({
      prompt: "inspect repo",
      workingDirectory: "/repo",
      mode: "read-only",
      model: "openai/gpt-5",
    })
    expect(ro.slice(0, 9)).toEqual([
      "run",
      "--format",
      "json",
      "--standalone",
      "--agent",
      "plan",
      "--model",
      "openai/gpt-5",
      "--",
    ])
    expect(ro.at(-1)).toContain("inspect repo")

    const rw = buildOpencodeResumeArgs({
      prompt: "apply patch",
      workingDirectory: "/repo",
      mode: "workspace-write",
      sessionId: "ses_d339ef0feffe8JmUkpFZJDM71c",
    })
    expect(rw.slice(0, 10)).toEqual([
      "run",
      "--format",
      "json",
      "--standalone",
      "--agent",
      "build",
      "--auto",
      "--session",
      "ses_d339ef0feffe8JmUkpFZJDM71c",
      "--",
    ])
    expect(rw.at(-1)).toContain("apply patch")
  })

  test("applies JSONL events into live state and transcript", () => {
    const state = createOpencodeLiveState()
    applyOpencodeEvent(
      state,
      JSON.stringify({
        type: "tool_use",
        sessionID: "ses_d339ef0feffe8JmUkpFZJDM71c",
        part: { id: "call_1", tool: "read", state: { status: "completed", output: "ok" } },
      }),
    )
    applyOpencodeEvent(
      state,
      JSON.stringify({
        type: "step_finish",
        sessionID: "ses_d339ef0feffe8JmUkpFZJDM71c",
        part: { reason: "tool-calls" },
      }),
    )
    expect(state.completed).toBe(false)

    applyOpencodeEvent(
      state,
      JSON.stringify({
        type: "text",
        sessionID: "ses_d339ef0feffe8JmUkpFZJDM71c",
        part: { id: "prt_text", text: "Final answer" },
      }),
    )
    applyOpencodeEvent(
      state,
      JSON.stringify({
        type: "step_finish",
        sessionID: "ses_d339ef0feffe8JmUkpFZJDM71c",
        part: { reason: "stop" },
      }),
    )
    expect(state.sessionId).toBe("ses_d339ef0feffe8JmUkpFZJDM71c")
    expect(state.completed).toBe(true)
    expect(liveAnswer(state)).toBe("Final answer")
    expect(state.transcript.map((item) => item.kind)).toEqual(["tool_use", "message"])
  })

  test("records error events and clamps timeouts", () => {
    const state = createOpencodeLiveState()
    applyOpencodeEvent(
      state,
      JSON.stringify({
        type: "error",
        sessionID: "ses_d339ef0feffe8JmUkpFZJDM71c",
        error: { message: "Model unavailable" },
      }),
    )
    expect(state.error).toBe("Model unavailable")
    expect(state.completed).toBe(false)
    expect(resolveTimeoutMs(1000)).toBe(30_000)
    expect(resolveTimeoutMs(999_999_999)).toBe(30 * 60 * 1000)
  })
})
