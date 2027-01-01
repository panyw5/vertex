import { expect, test } from "bun:test"

const source = await Bun.file(new URL("./session-composer-region.tsx", import.meta.url)).text()

test("child-agent list refreshes do not key the menu lifetime to a new data object", () => {
  const branch = source.match(/<Show\s+when=\{childAgentMenu\(\)\s*\?\s*"menu"\s*:\s*undefined\}\s+keyed>([\s\S]*?)<\/Show>/)
  expect(branch).not.toBeNull()
  // Keying by a constant presence sentinel keeps the mounted menu alive across refreshes
  // while avoiding Solid's non-keyed <Show> narrowed accessor throwing during teardown.
  expect(branch![1]).toContain("const menu = () => childAgentMenu() ?? initial")
  expect(branch![1]).toContain("entries={menu().entries}")
  expect(branch![1]).toContain("onOpen={menu().onOpen}")
})
