import { expect, test } from "bun:test"
import { createViewerStorage, preferenceKeys, readFolds, readNumber, readWrap } from "../src/viewer-storage"

function fixture() {
  const legacy = new Map<string, string>()
  const global = new Map<string, string>()
  const workspaces = new Map<string, Map<string, string>>()
  const store = (values: Map<string, string>) => ({
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => void values.set(key, value),
    remove: async (key: string) => void values.delete(key),
  })
  const storage = {
    global: store(global),
    workspace(directory: string) {
      if (!workspaces.has(directory)) workspaces.set(directory, new Map())
      return store(workspaces.get(directory)!)
    },
  }
  const local = () => ({
    getItem: (key: string) => legacy.get(key) ?? null,
    setItem: (key: string, value: string) => void legacy.set(key, value),
    removeItem: (key: string) => void legacy.delete(key),
  })
  const warnings: string[] = []
  const warn = (message: string) => warnings.push(message)
  const signal = new AbortController()
  const persistence = createViewerStorage({ storage, signal: signal.signal }, warn, local)
  return { legacy, global, workspaces, storage, local, warn, warnings, signal, persistence }
}

const active = () => true
const font = readNumber(0.7, 2.2)

test("global migration imports a valid miss once and leaves existing or invalid values alone", async () => {
  const { legacy, global, persistence } = fixture()
  legacy.set(preferenceKeys.font, "1.25")
  legacy.set(preferenceKeys.spacing, "invalid")
  legacy.set(preferenceKeys.wrap, "1")
  global.set(preferenceKeys.wrap, "0")
  const values: unknown[] = []
  const apply = (value: unknown) => values.push(value)
  await persistence.preference(preferenceKeys.font).load(font, apply, active)
  await persistence.preference(preferenceKeys.font).load(font, apply, active)
  await persistence.preference(preferenceKeys.spacing).load(readNumber(0.8, 1.5), apply, active)
  await persistence.preference(preferenceKeys.wrap).load(readWrap, apply, active)
  expect(values).toEqual([1.25, 1.25, false])
  expect(global.get(preferenceKeys.font)).toBe("1.25")
  expect(legacy.has(preferenceKeys.font)).toBe(false)
  expect(legacy.get(preferenceKeys.spacing)).toBe("invalid")
  expect(legacy.get(preferenceKeys.wrap)).toBe("1")
})

test("failed host reads and writes leave legacy data available for retry", async () => {
  const { storage, legacy, global, persistence, warnings } = fixture()
  const key = preferenceKeys.font
  legacy.set(key, "1.25")
  const { get, set } = storage.global
  storage.global.get = async () => {
    throw Error("read unavailable")
  }
  const values: number[] = []
  const apply = (value: number) => values.push(value)
  await persistence.preference(key).load(font, apply, active)
  expect(values).toEqual([])
  expect(global.has(key)).toBe(false)
  storage.global.get = get
  storage.global.set = async () => {
    throw Error("write unavailable")
  }
  await persistence.preference(key).load(font, apply, active)
  expect(legacy.get(key)).toBe("1.25")
  expect(warnings).toHaveLength(2)
  storage.global.set = set
  await persistence.preference(key).load(font, apply, active)
  expect(legacy.has(key)).toBe(false)
})

test("a late preference read cannot overwrite new input or migrate over it", async () => {
  const { storage, legacy, global, persistence } = fixture()
  const key = preferenceKeys.font
  legacy.set(key, "1.25")
  const started = Promise.withResolvers<void>()
  const result = Promise.withResolvers<string | null>()
  storage.global.get = () => {
    started.resolve()
    return result.promise
  }
  const entry = persistence.preference(key)
  let value = 1
  const load = entry.load(font, (next) => (value = next), active)
  await started.promise
  value = 1.5
  const write = entry.write("1.5")
  result.resolve(null)
  await Promise.all([load, write])
  expect(value).toBe(1.5)
  expect(global.get(key)).toBe("1.5")
  expect(legacy.get(key)).toBe("1.25")
})

test("a remounted viewer's write is ordered after an in-flight migration", async () => {
  const { storage, legacy, global, persistence } = fixture()
  const key = preferenceKeys.font
  legacy.set(key, "1.25")
  const started = Promise.withResolvers<void>()
  const complete = Promise.withResolvers<void>()
  const { set } = storage.global
  storage.global.set = async (name, value) => {
    if (value === "1.25") {
      started.resolve()
      await complete.promise
    }
    await set(name, value)
  }
  const load = persistence.preference(key).load(font, () => {}, active)
  await started.promise
  const write = persistence.preference(key).write("1.5")
  legacy.set(key, "1.1")
  complete.resolve()
  await Promise.all([load, write])
  expect(global.get(key)).toBe("1.5")
  expect(legacy.get(key)).toBe("1.1")
})

test("folds use short keys and stay scoped by workspace, file and revision", async () => {
  const { legacy, global, workspaces, persistence } = fixture()
  const path = `/shared/${"深".repeat(250)}.nb`
  const value = JSON.stringify({ revision: "r1", folds: { 1: true, 2: false } })
  legacy.set(`oc-nb-fold:${path}`, value)
  const folds = persistence.folds("/work-a", path)
  const seen: unknown[] = []
  const apply = (value: unknown) => seen.push(value)
  await folds.load(readFolds("r2"), apply, active)
  expect(legacy.has(`oc-nb-fold:${path}`)).toBe(true)
  await folds.load(readFolds("r1"), apply, active)
  await persistence.folds("/work-b", path).load(readFolds("r1"), apply, active)
  await persistence.folds("/work-a", "/other.nb").load(readFolds("r1"), apply, active)
  await persistence.folds("/work-a", path).load(readFolds("r1"), apply, active)
  expect(seen).toEqual([{ 1: true, 2: false }, { 1: true, 2: false }])
  expect([...workspaces.get("/work-a")!.keys()][0]).toMatch(/^fold:[a-f0-9]{64}$/)
  expect(global.size).toBe(0)
  expect(legacy.has(`oc-nb-fold:${path}`)).toBe(false)
  expect(readFolds("r1")('{"revision":"r1","folds":{"__proto__":true}}')).toBeUndefined()
  expect(readFolds("r1")('{"revision":"r1","folds":{"1":"true"}}')).toBeUndefined()
})

test.each(["switch", "abort", "toggle"] as const)("ignores an in-flight fold read after %s", async (change) => {
  const { storage, persistence, signal, legacy } = fixture()
  const start = Promise.withResolvers<void>()
  const result = Promise.withResolvers<string | null>()
  const value = '{"revision":"r1","folds":{"0":true}}'
  legacy.set("oc-nb-fold:/old.nb", value)
  let writes = 0
  storage.workspace = () => ({
    get: () => {
      start.resolve()
      return result.promise
    },
    set: async () => void writes++,
    remove: async () => {},
  })
  let current = true
  const seen: unknown[] = []
  const entry = persistence.folds("/work", "/old.nb")
  const read = entry.load(readFolds("r1"), (value) => seen.push(value), () => current)
  await start.promise
  let write: Promise<void> | undefined
  if (change === "switch") current = false
  if (change === "abort") signal.abort()
  if (change === "toggle") write = entry.write('{"revision":"r1","folds":{"0":false}}')
  result.resolve(null)
  await Promise.all([read, write])
  expect(seen).toEqual([])
  expect(writes).toBe(change === "toggle" ? 1 : 0)
  expect(legacy.get("oc-nb-fold:/old.nb")).toBe(value)
})

test("old hosts can still read and write local preferences", async () => {
  const { legacy, local, warn } = fixture()
  const entry = createViewerStorage({}, warn, local).preference(preferenceKeys.wrap)
  await entry.write("0")
  expect(legacy.get(preferenceKeys.wrap)).toBe("0")
  let value = true
  const reopened = createViewerStorage({}, warn, local).preference(preferenceKeys.wrap)
  await reopened.load(readWrap, (next) => (value = next), active)
  expect(value).toBe(false)
})
