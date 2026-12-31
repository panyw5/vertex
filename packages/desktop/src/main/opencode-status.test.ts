import { expect, test } from "bun:test"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { getOpencodeInfo, parseOpencodeSettings, testOpencodeConfig } from "./opencode-status"

const home = join(tmpdir(), "opencode-missing-cli-home")

test("probes the configured OpenCode executable", async () => {
  const config = { enabled: true, binaryPath: process.execPath, configHome: home }
  const info = await getOpencodeInfo(config)
  expect(info.binaryPath).toBe(process.execPath)
  expect(info.configHome).toBe(home)
  expect(info.configPath).toBe(join(home, "opencode.json"))
  expect(info.configExists).toBe(false)
  expect(info.installed).toBe(true)
  expect(info.version).toBeTruthy()
  expect((await testOpencodeConfig(config)).ok).toBe(true)
})

test("reports an invalid OpenCode executable as unavailable", async () => {
  const config = { enabled: true, binaryPath: join(process.execPath, "missing") }
  expect((await getOpencodeInfo(config)).installed).toBe(false)
  expect((await testOpencodeConfig(config)).ok).toBe(false)
})

test("reads only the model from opencode.json or opencode.jsonc", () => {
  const json = JSON.stringify({ model: "openai/gpt-5", apiKey: "secret" })
  const jsonc = `{ // comment\n  "model": "anthropic/claude-sonnet",\n}`
  expect(parseOpencodeSettings(json)).toEqual([{ label: "Model", value: "openai/gpt-5" }])
  expect(parseOpencodeSettings(jsonc)).toEqual([{ label: "Model", value: "anthropic/claude-sonnet" }])
  expect(parseOpencodeSettings("{ not json")).toEqual([])
  expect(parseOpencodeSettings("[]")).toEqual([])
})
