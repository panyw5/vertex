import { describe, expect, test } from "bun:test"
import { UI_LOCALE_HEADER } from "@opencode-ai/core/locale"
import { AssistantApiError, createAssistantApi } from "./api"

function mock(response: () => Response = () => Response.json([])) {
  const requests: Request[] = []
  const transport = (async (req: Request) => {
    requests.push(req)
    return response()
  }) as typeof fetch
  const api = createAssistantApi({ server: { url: "http://localhost:4096/", password: "secret" }, fetch: transport, locale: () => "zh" })
  return { api, requests }
}

describe("assistant API", () => {
  test("uses the supplied Request transport, SDK auth and locale, without project scope", async () => {
    const { api, requests } = mock()
    expect(await api.list()).toEqual([])
    const req = requests[0]!
    expect(req.url).toBe("http://localhost:4096/assistant")
    expect(req.headers.get("authorization")).toBe(`Basic ${btoa("opencode:secret")}`)
    expect(req.headers.get(UI_LOCALE_HEADER)).toBe("zh")
    expect(req.headers.has("x-opencode-directory")).toBe(false)
    expect(req.headers.has("content-type")).toBe(false)
  })

  test("encodes IDs, paths and pagination", async () => {
    const { api, requests } = mock()
    await api.timeline("a/b", 17, 101)
    await api.readFile("a/b", "memory/a + 中.md")
    expect(requests[0]?.url).toBe("http://localhost:4096/assistant/a%2Fb/timeline?before=17&limit=100")
    expect(new URL(requests[1]!.url).searchParams.get("path")).toBe("memory/a + 中.md")
  })

  test("sends contract mutation bodies and paths", async () => {
    const { api, requests } = mock(() => Response.json(true))
    const parts = [{ type: "text" as const, text: "Hello" }]
    await api.prompt("ast_example", parts)
    await api.saveFile("ast_example", "MEMORY.md", "Example")
    await api.confirm("ast_example", "awk_example")
    expect(await api.delete("ast_example")).toBe(true)
    expect(requests.map((req) => req.method)).toEqual(["POST", "PUT", "POST", "DELETE"])
    expect(requests[0]?.headers.get("content-type")).toBe("application/json")
    expect(await requests[0]!.json()).toEqual({ parts })
    expect(await requests[1]!.json()).toEqual({ path: "MEMORY.md", content: "Example" })
    expect(new URL(requests[2]!.url).pathname).toBe("/assistant/ast_example/work/awk_example/confirm")
  })

  test("surfaces conflict details and rejects an HTML fallback", async () => {
    const conflict = mock(() => Response.json({ data: { message: "Primary already exists" } }, { status: 409 }))
    expect(await conflict.api.create({ name: "Primary", primary: true }).catch((err) => err)).toMatchObject({ status: 409, message: "Primary already exists" })
    const oldServer = mock(() => new Response("<!doctype html>"))
    await expect(oldServer.api.list()).rejects.toBeInstanceOf(AssistantApiError)
  })
})
