import { describe, expect, test } from "bun:test"
import { assembleExportBundle, redactExportConfig, type ExportConfig } from "./extra-agent-export-bundle"

const config: ExportConfig = {
  openclaw: { enabled: true, token: "fixture-gateway-value", url: "wss://me:fixture-password@example.test/ws/private?key=fixture-query#fixture-fragment" },
  hermes: { enabled: false, hermesHome: "/home/test/.hermes" },
  genericagent: { enabled: true, genericAgentDir: "/home/test/generic" },
}

describe("extra agent export bundle", () => {
  test("allowlists config fields and strips every URL component except the origin", () => {
    const openclaw = { ...config.openclaw, extra: "fixture-unexpected-value" }
    expect(redactExportConfig({ ...config, openclaw })).toEqual({
      openclaw: { enabled: true, token: "[REDACTED]", url: "wss://example.test" },
      hermes: { enabled: false, hermesHome: "/home/test/.hermes" },
      genericagent: { enabled: true, genericAgentDir: "/home/test/generic" },
    })
    expect(redactExportConfig({ ...config, openclaw: { ...openclaw, url: "fixture-not-a-url" } }).openclaw.url).toBe(
      "[REDACTED]",
    )
  })

  test("retains transcript text, redacts secrets and distinguishes empty from unavailable history", () => {
    const result = assembleExportBundle({
      config,
      exportedAt: "2027-01-01T00:00:00.000Z",
      secrets: ["fixture-environment-value"],
      agents: [
        {
          id: "openclaw",
          sessions: [
            {
              id: "../unsafe-name",
              title: "Chat fixture-gateway-value",
              messages: [
                {
                  info: { role: "user", time: { created: 123 } },
                  parts: [
                    { type: "text", text: 'Hello fixture-environment-value. api_key="fixture-text-key"' },
                    { type: "tool", state: { output: "fixture-tool-output" } },
                  ],
                },
              ],
            },
            { id: "unavailable" },
          ],
        },
        { id: "hermes", sessions: [] },
        { id: "genericagent", sessions: [], note: "No running bridge" },
      ],
    })
    expect(result.incomplete).toBe(true)
    expect(result.files.map((file) => file.name)).toEqual(["config.json", "openclaw.json", "hermes.json", "manifest.json"])
    const delivered = result.files.map((file) => file.content).join("\n")
    expect(delivered).not.toContain("fixture-")
    expect(JSON.parse(result.files[1].content)).toEqual([
      { id: "../unsafe-name", title: "Chat [REDACTED]", messages: [{ role: "user", created: 123, text: ["Hello [REDACTED]. api_key=[REDACTED]"] }] },
      { id: "unavailable", note: "Transcript unavailable" },
    ])
    expect(JSON.parse(result.files[3].content).agents).toEqual([
      { id: "openclaw", file: "openclaw.json", exportedSessions: 1, failedSessions: 1 },
      { id: "hermes", file: "hermes.json", exportedSessions: 0, failedSessions: 0 },
      { id: "genericagent", exportedSessions: 0, failedSessions: 0, note: "No running bridge" },
    ])
  })
})
