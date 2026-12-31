import { describe, expect, test } from "bun:test"
import { cliCommand, createCliParser, validID } from "../../src/agent-backend/cli-protocol"
import { createCliToolEvents } from "../../src/agent-backend/cli-tool-events"
import { cliAdvisors, cliModes } from "@opencode-ai/util/cli-capabilities"
import { acpCommands } from "@opencode-ai/util/acp-command"

// Event shapes captured from opencode v2.7.0 `opencode run --format json`.
const SID = "ses_d339ef0feffe8JmUkpFZJDM71c"
const OTHER = "ses_d339e9462ffeRDypF2bwIykX3V"
const modes = ["restricted", "workspace-write", "vendor-default", "full-access"]

function feed(parser: ReturnType<typeof createCliParser>, events: unknown[]) {
  for (const event of events) parser.push(JSON.stringify(event))
  return parser.snapshot()
}

describe("opencode CLI protocol", () => {
  test("registers CLI modes and the ACP command", () => {
    expect(cliAdvisors).toContain("opencode")
    expect(cliModes("opencode")).toEqual(modes)
    expect(acpCommands("opencode")).toEqual([["opencode", "acp"]])
    expect(validID("opencode", SID)).toBe(true)
    expect(validID("opencode", "not-a-session")).toBe(false)
    expect(validID("opencode", "ses_short")).toBe(false)
  })

  test("builds argv for every permission mode", () => {
    const base = ["opencode", "run", "--format", "json", "--standalone"]
    expect(cliCommand({ advisor: "opencode", cwd: "/repo", prompt: "hi", mode: "restricted", stdin: true })).toEqual([
      ...base,
      "--agent",
      "plan",
    ])
    expect(
      cliCommand({
        advisor: "opencode",
        cwd: "/repo",
        prompt: "hi",
        mode: "workspace-write",
        model: "openai/gpt-5",
        stdin: true,
      }),
    ).toEqual([...base, "--agent", "build", "--auto", "--model", "openai/gpt-5"])
    expect(
      cliCommand({
        advisor: "opencode",
        cwd: "/repo",
        prompt: "-x",
        mode: "vendor-default",
        sessionID: SID,
        stdin: false,
      }),
    ).toEqual([...base, "--session", SID, "--", "-x"])
    expect(cliCommand({ advisor: "opencode", cwd: "/repo", prompt: "hi", mode: "full-access", stdin: true })).toEqual([
      ...base,
      "--agent",
      "build",
      "--auto",
    ])
  })

  test("parses multi-step tool calls, text parts, and terminal step_finish", () => {
    const parser = createCliParser("opencode")
    const mid = feed(parser, [
      { type: "step_start", sessionID: SID, part: { id: "prt_1", type: "step-start" } },
      {
        type: "tool_use",
        sessionID: SID,
        part: {
          partID: "prt_2",
          type: "tool",
          id: "call_1",
          tool: "read",
          state: { status: "completed", input: { path: "package.json" }, output: "{}" },
        },
      },
      { type: "step_finish", sessionID: SID, part: { id: "prt_3", type: "step-finish", reason: "tool-calls" } },
    ])
    expect(mid.completed).toBe(false)
    expect(mid.sessionID).toBe(SID)

    const final = feed(parser, [
      { type: "step_start", sessionID: SID, part: { id: "prt_4", type: "step-start" } },
      { type: "text", sessionID: SID, part: { id: "prt_5", type: "text", text: "PONG" } },
      { type: "step_finish", sessionID: SID, part: { id: "prt_6", type: "step-finish", reason: "stop" } },
    ])
    expect(final).toEqual({ sessionID: SID, text: "PONG", completed: true })
  })

  test("reports error events and rejects mismatched session IDs", () => {
    const parser = createCliParser("opencode")
    const failed = feed(parser, [
      {
        type: "error",
        sessionID: SID,
        error: { type: "provider.no-route", message: "Model unavailable: bad/model" },
      },
    ])
    expect(failed.completed).toBe(false)
    expect(failed.error).toContain("Model unavailable")

    const wrong = createCliParser("opencode", { sessionID: SID })
    const mismatched = feed(wrong, [
      { type: "step_start", sessionID: OTHER, part: { id: "prt_1", type: "step-start" } },
    ])
    expect(mismatched.error).toBe("Unexpected CLI session identity")
  })

  test("observes tool_use events for transcript display", () => {
    const tools = createCliToolEvents("opencode")
    tools.push({
      type: "tool_use",
      sessionID: SID,
      part: {
        partID: "prt_tool1",
        type: "tool",
        id: "call_1",
        tool: "read",
        state: { status: "completed", input: { path: "package.json" }, output: "line 1" },
      },
    })
    tools.push({
      type: "tool_use",
      sessionID: SID,
      part: {
        partID: "prt_tool2",
        type: "tool",
        id: "call_2",
        tool: "bash",
        state: { status: "error", input: { command: "false" }, error: "Exit 1" },
      },
    })
    expect(tools.snapshot()).toEqual([
      { id: "cli-tool:call_1", kind: "tool_use", title: "read · package.json", text: "line 1", status: "completed" },
      { id: "cli-tool:call_2", kind: "command", title: "bash · false", text: "Exit 1", status: "error" },
    ])
  })
})
