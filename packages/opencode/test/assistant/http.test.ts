import { expect, test } from "bun:test"
import { Server } from "@/server/server"
import { SessionID } from "@/session/schema"
import { tmpdir } from "../fixture/fixture"

test("/assistant CRUD, timeline and memory over HTTP", async () => {
  await using tmp = await tmpdir()
  const request = (route: string, method = "GET", body?: object) =>
    Server.Default().app.request(route, {
      method,
      headers: { "x-opencode-directory": tmp.path, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const created = await request("/assistant", "POST", { name: "HTTP primary", primary: true })
  expect(created.status).toBe(200)
  const assistant = await created.json()
  const route = `/assistant/${assistant.id}`
  try {
    expect((await request("/assistant", "POST", { name: "Duplicate", primary: true })).status).toBe(409)
    expect(await (await request(route)).json()).toMatchObject({ id: assistant.id, status: "unconfigured" })
    expect(await (await request(`${route}/timeline?limit=10`)).json()).toEqual({ events: [], more: false })
    expect(await (await request(`${route}/sessions`)).json()).toEqual([])
    expect((await request(`${route}/sessions/${SessionID.descending()}/activate`, "POST")).status).toBe(404)
    expect((await request(`${route}/timeline?limit=101`)).status).toBe(400)
    expect(
      await (await request(`${route}/memory/file`, "PUT", { path: "MEMORY.md", content: "hello" })).json(),
    ).toEqual({ path: "MEMORY.md", content: "hello" })
    expect((await request(`${route}/memory/file?path=memory%2F..%2FSOUL.md`)).status).toBe(400)
  } finally {
    expect((await request(route, "DELETE")).status).toBe(200)
  }
  expect((await request(route)).status).toBe(404)
  expect((await request(`${route}/sessions`)).status).toBe(404)
}, 20_000)
