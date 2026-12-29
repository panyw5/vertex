import DOMPurify from "dompurify"

const markdownControlSlots = new Set([
  "markdown-fence-preview",
  "markdown-fence-toggle",
  "markdown-fence-retry",
  "markdown-copy-button",
  "markdown-expand-button",
  "markdown-expand-label",
])

export function createMarkdownSanitizer(window?: Parameters<typeof DOMPurify>[0]) {
  // Keep both hooks and parsed allow-lists private to Markdown, not other consumers.
  const purifier = DOMPurify(window)
  if (purifier.isSupported) {
    purifier.setConfig({
      USE_PROFILES: { html: true, svg: true, mathMl: true },
      SANITIZE_NAMED_PROPS: true,
      FORBID_TAGS: ["style"],
      FORBID_CONTENTS: ["style", "script"],
    })
    purifier.addHook("uponSanitizeAttribute", (_node, attr) => {
      if (attr.attrName !== "data-slot" || !markdownControlSlots.has(attr.attrValue)) return
      attr.keepAttr = false
      console.debug("[code-fence] strip reserved Markdown control slot")
    })
    purifier.addHook("afterSanitizeAttributes", (node) => {
      if (node.nodeName.toLowerCase() !== "a" || node.getAttribute("target") !== "_blank") return
      const rel = new Set((node.getAttribute("rel") ?? "").split(/\s+/).filter(Boolean))
      rel.add("noopener")
      rel.add("noreferrer")
      node.setAttribute("rel", [...rel].join(" "))
    })
  }
  return (html: string) => (purifier.isSupported ? purifier.sanitize(html) : "")
}

export const sanitizeMarkdown = createMarkdownSanitizer(typeof window === "undefined" ? undefined : window)
