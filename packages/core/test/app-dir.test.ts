import { describe, expect, test } from "bun:test"
import { appDir, channelDatabaseFile, DATABASE_FILE } from "../src/app-dir"

describe("appDir", () => {
  test("defaults to the Vertex data directory", () => {
    expect(appDir({})).toBe("vertex")
    expect(DATABASE_FILE).toBe("vertex.db")
  })

  test("uses the desktop channel directory", () => {
    expect(appDir({ VERTEX_APP_DIR: "vertex-dev" })).toBe("vertex-dev")
  })

  test("rejects directory names that could escape the data root", () => {
    expect(appDir({ VERTEX_APP_DIR: "../opencode" })).toBe("vertex")
    expect(appDir({ VERTEX_APP_DIR: "a/b" })).toBe("vertex")
    expect(appDir({ VERTEX_APP_DIR: "  " })).toBe("vertex")
  })

  test("names channel databases after Vertex", () => {
    expect(channelDatabaseFile("local")).toBe("vertex-local.db")
    expect(channelDatabaseFile("feat/x")).toBe("vertex-feat-x.db")
  })
})
