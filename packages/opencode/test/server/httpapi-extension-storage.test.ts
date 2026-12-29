import { expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import path from "node:path"
import { ConfigProvider, Context, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { dataDirectory } from "../../src/extension/data"
import { ExtensionRegistry } from "../../src/extension/registry"
import { ExtensionID } from "../../src/extension/schema"
import { ExtensionStorage } from "../../src/extension/storage"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { extensionPackage } from "../extension/fixture"
import { tmpdir } from "../fixture/fixture"

test("extension storage HttpApi enforces authorization, validation and enablement", async () => {
  const id = ExtensionID.make(`test.http-storage-${randomUUID()}`)
  await using tmp = await tmpdir({ dispose: () => rm(dataDirectory(id), { recursive: true, force: true }) })
  const registry = path.join(tmp.path, "registry.json")
  const previous = process.env.OPENCODE_EXTENSION_REGISTRY_FILE
  process.env.OPENCODE_EXTENSION_REGISTRY_FILE = registry
  const app = HttpRouter.toWebHandler(
    HttpApiApp.routes.pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            OPENCODE_SERVER_PASSWORD: "test-password",
            OPENCODE_SERVER_USERNAME: "opencode",
          }),
        ),
      ),
    ),
    { disableLogger: true },
  )
  const context = Context.empty() as Context.Context<unknown>
  const request = (body: unknown, options?: { auth?: boolean; id?: string }) =>
    app.handler(
      new Request(`http://localhost/global/extension/${options?.id ?? id}/storage`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(options?.auth === false ? {} : { Authorization: `Basic ${btoa("opencode:test-password")}` }),
        },
        body: JSON.stringify(body),
      }),
      context,
    )
  try {
    await ExtensionRegistry.link(await extensionPackage(tmp.path, { id }), undefined, registry)
    const get = { op: "get", key: "pref" }
    const set = { op: "set", key: "pref", value: "local" }
    expect((await request(get, { auth: false })).status).toBe(401)
    expect((await request(get, { id: "test.missing" })).status).toBe(404)
    expect((await request(get, { id: "test.bad%2Foutside" })).status).toBe(400)
    for (const body of [
      { ...get, op: "list" },
      { ...get, op: "set" },
      { ...set, value: null },
      { ...get, value: "not-used" },
      { ...get, key: "" },
      { ...get, directory: "" },
      { ...get, directory: "../relative" },
      { ...get, directory: path.join(tmp.path, "missing") },
      { ...get, directory: registry },
    ]) {
      expect((await request(body)).status).toBe(400)
    }
    const large = await request({ ...set, value: "x".repeat(ExtensionStorage.MAX_VALUE_BYTES + 1) })
    expect(large.status).toBe(413)
    expect(await large.json()).toMatchObject({ maxBytes: ExtensionStorage.MAX_VALUE_BYTES })

    const written = await request({ ...set, directory: tmp.path })
    expect(written.status).toBe(200)
    expect(await written.json()).toEqual({ value: "local" })
    expect(await (await request(get)).json()).toEqual({ value: null })
    expect(await (await request({ ...get, directory: tmp.path })).json()).toEqual({ value: "local" })

    await ExtensionRegistry.setEnabled(id, false, undefined, registry)
    for (const op of [get, set, { ...get, op: "remove" }]) expect((await request(op)).status).toBe(409)
    await ExtensionRegistry.setEnabled(id, true, undefined, registry)
    expect(await (await request({ ...get, directory: tmp.path })).json()).toEqual({ value: "local" })
    const removed = await request({ ...get, op: "remove", directory: tmp.path })
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ value: null })
  } finally {
    await app.dispose()
    if (previous === undefined) delete process.env.OPENCODE_EXTENSION_REGISTRY_FILE
    else process.env.OPENCODE_EXTENSION_REGISTRY_FILE = previous
  }
})
