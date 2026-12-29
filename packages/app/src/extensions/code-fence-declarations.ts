import type { CodeFenceDeclaration, ExtensionInfo } from "./types"

const languageName = /^[a-z0-9][a-z0-9+#._-]{0,31}$/

// Ignore malformed declarations from an incompatible or older server.
export function codeFenceDeclarations(manifest: ExtensionInfo): readonly CodeFenceDeclaration[] {
  const entries = manifest.contributes.codeFences
  if (!Array.isArray(entries)) return []
  const ids = new Set<string>()
  const languages = new Set<string>()
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || !entry.id.trim() || ids.has(entry.id)) return []
    if (typeof entry.title !== "string" || !entry.title.trim()) return []
    if (!Array.isArray(entry.languages) || entry.languages.length < 1 || entry.languages.length > 16) return []
    for (const language of entry.languages) {
      if (typeof language !== "string" || !languageName.test(language) || languages.has(language)) return []
      languages.add(language)
    }
    ids.add(entry.id)
  }
  return entries
}
