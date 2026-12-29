type Target = {
  ready(): boolean
  capture(): (text: string) => void
}

// Hidden sessions can remain mounted. Never fall back to whichever editor last had focus.
export function createComposerTargets() {
  const targets = new Map<string, Set<Target>>()
  function register(scope: string, target: Target) {
    const entries = targets.get(scope) ?? new Set<Target>()
    entries.add(target)
    targets.set(scope, entries)
    return () => {
      if (entries.delete(target) && !entries.size) targets.delete(scope)
    }
  }

  function resolve(scope: string) {
    const matches = [...(targets.get(scope) ?? [])].filter((target) => target.ready())
    if (matches.length !== 1) throw new DOMException("No unique active editor", "ComposerUnavailableError")
    return matches[0]
  }

  function capture(scope: string, expected?: Target) {
    const target = resolve(scope)
    if (expected && target !== expected) throw new DOMException("Editor changed", "AbortError")
    const insert = target.capture()
    return (text: string) => {
      if (typeof text !== "string" || !/[^\u200B]/.test(text) || text.length > 65_536 || text.includes("\0")) {
        throw new TypeError("Expected 1–65536 characters without NUL")
      }
      if (resolve(scope) !== target) throw new DOMException("Editor changed", "AbortError")
      insert(text.replace(/\r\n?/g, "\n").replace(/\u200B/g, ""))
    }
  }

  return { register, capture }
}

export const composerTargets = createComposerTargets()
