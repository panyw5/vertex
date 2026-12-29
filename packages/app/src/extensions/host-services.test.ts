import { expect, test } from "bun:test"
import { createHostServices } from "./host-services"
import { createExtensionBridge } from "./api"

const read = () => ({ locale: "en", theme: "default" })

test("host snapshots are immutable; a throwing subscriber cannot interrupt delivery and abort removes listeners", () => {
  const controller = new AbortController()
  const services = createHostServices(read, { storage: async () => null }, () => 1)
  const { host } = services.bind("example.test", controller.signal)
  expect(Object.isFrozen(host.snapshot())).toBe(true)
  const seen: string[] = []
  const off = host.onChange(() => {
    throw new Error("subscriber failure")
  })
  host.onChange((s) => {
    seen.push(s.locale)
  })
  services.publish({ ...read(), locale: "zh" })
  off()
  controller.abort()
  services.publish(read())
  expect(seen).toEqual(["zh"])
  expect(() => host.snapshot()).toThrow()
})

test("storage captures workspace, connection and activation instead of retargeting operations", async () => {
  let client = {}
  const requests: string[] = []
  const controller = new AbortController()
  const services = createHostServices(
    read,
    {
      async storage(id, body) {
        requests.push([id, body.directory, body.op, body.key].join(":"))
        return null
      },
    },
    () => client,
  )
  const { storage } = services.bind("a", controller.signal)
  expect(() => storage.workspace("")).toThrow()
  await storage.workspace("/A").set("key", "1")
  const result = storage.global.get("key")
  client = {}
  await expect(result).rejects.toThrow()
  await expect(storage.global.remove("key")).rejects.toThrow()
  const next = services.bind("a", controller.signal)
  controller.abort()
  await expect(next.storage.global.get("key")).rejects.toThrow()
  expect(requests).toEqual(["a:/A:set:key", "a::get:key"])
})

test("bridge posts workspace storage to the authenticated extension endpoint", async () => {
  const bridge = createExtensionBridge({
    serverURL: () => "http://localhost:4000",
    headers: () => ({ authorization: "test" }),
    fetch: (async (url, init) => {
      expect(String(url)).toBe("http://localhost:4000/global/extension/demo/storage")
      expect(new Headers(init?.headers).get("authorization")).toBe("test")
      expect(JSON.parse(String(init?.body))).toEqual({ directory: "/A", op: "get", key: "k" })
      return Response.json({ value: "persisted" })
    }) as typeof fetch,
  })
  expect(await bridge.storage("demo", { directory: "/A", op: "get", key: "k" }, new AbortController().signal)).toBe(
    "persisted",
  )
})
