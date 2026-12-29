let nextKey = 0
const keys = new WeakMap<Node, string>()

export function markdownEnhancement<T extends HTMLElement>(node: T): T {
  keys.set(node, `markdown-enhancement:${++nextKey}`)
  return node
}

export const markdownEnhancementKey = (node: Node) => keys.get(node)

export function insideMarkdownEnhancement(node: Element, selector: string) {
  for (let match = node.closest(selector); match; match = match.parentElement?.closest(selector) ?? null) {
    if (keys.has(match)) return true
  }
  return false
}
