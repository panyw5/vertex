import { expect, test } from "bun:test"
import type { Branch } from "./fork-data"
import { bubbleText, forkTree, resolveQuickQAMessageID } from "./fork-tree"

function branch(id: string, texts: string[], source?: string, index = 2): Branch {
  return {
    node: { id } as Branch["node"],
    edge: source
      ? {
          id,
          source,
          target: id,
          type: "fork",
          strategy: "native-copy",
          anchor: { kind: "message", store: "legacy", messageID: source + index, side: "before" },
        }
      : undefined,
    messages: texts.map((text, i) => ({
      id: id + i,
      userID: id + (i - (i % 2)),
      role: i % 2 ? "assistant" : "user",
      text,
    })),
  }
}

test("one reply per turn retains the last visible message and maps earlier steps to it", () => {
  const root = branch("a", ["question", "progress"])
  root.messages.push(
    ...["", "update", "checking", "final", ""].map((text, i) => ({ ...root.messages[1], id: `step${i}`, text })),
    ...branch("next", ["follow-up", "answer"]).messages,
  )
  const child = branch("b", ["question", "progress", "fork"], "a", 2)
  child.edge!.anchor = { kind: "message", store: "legacy", messageID: "a1", side: "after" }
  const tree = forkTree([root, child], "a", "a1")
  expect(tree.nodes.map((node) => node.message?.text)).toEqual(["question", "final", "follow-up", "answer", "fork"])
  expect(tree.active?.message?.id).toBe("step3")
  expect(tree.active?.messages.map((m) => m.id)).toEqual(["a1", "step1", "step2", "step3"])
  expect(bubbleText(tree.active!)).toBe("progress\n\nupdate\n\nchecking\n\nfinal")
  expect(tree.nodes.at(-1)?.parent).toBe(tree.active)
})

test("resolveQuickQAMessageID locates the exact assistant message across multi-reply turns", () => {
  const root = branch("a", ["好的从 1. 开始做", "# $T_3$ 校准完成\n\n阶段一结果"])
  root.messages.push(
    {
      ...root.messages[1],
      id: "msg_stage2",
      text: "# 阶段二\n\n**Wilson 线只能看到其中的三类函数**，两个大小为 3 的块只能由 spectral flow 得到。",
    },
    {
      ...root.messages[1],
      id: "msg_stop",
      text: "我在这里停下。阶段一和阶段二都已完成。",
    },
  )
  const tree = forkTree([root], "a")
  const assistantBubble = tree.nodes[1]
  expect(assistantBubble.messages.map((m) => m.id)).toEqual(["a1", "msg_stage2", "msg_stop"])

  // Explicit messageID takes precedence.
  expect(
    resolveQuickQAMessageID(assistantBubble, {
      messageID: "a1",
      selectedText: "我在这里停下",
    }),
  ).toBe("a1")

  // Matches markdown or plain text inside an earlier assistant reply.
  expect(
    resolveQuickQAMessageID(assistantBubble, {
      selectedMarkdown: "**Wilson 线只能看到其中的三类函数**，两个大小为 3 的块只能由 spectral flow 得到。",
      selectedText: "Wilson 线只能看到其中的三类函数，两个大小为 3 的块只能由 spectral flow 得到。",
    }),
  ).toBe("msg_stage2")

  expect(
    resolveQuickQAMessageID(assistantBubble, {
      selectedText: "Wilson 线只能看到其中的三类函数，两个大小为 3 的块只能由 spectral flow 得到。",
    }),
  ).toBe("msg_stage2")

  // Disambiguates repeated phrases using prefix/suffix context.
  expect(
    resolveQuickQAMessageID(assistantBubble, {
      selectedText: "阶段一",
      prefix: "停下。",
      suffix: "和阶段二",
    }),
  ).toBe("msg_stop")
})

test("siblings and a nested fork share copied history even with new IDs", () => {
  const root = branch("a", ["hello", "hi", "continue"])
  const left = branch("b", ["hello", "hi", "left"], "a")
  const right = branch("c", ["hello", "hi", "right"], "a")
  const nested = branch("d", ["hello", "hi", "other"], "b")
  const tree = forkTree([left, nested, right, root], "b", "b2")
  expect(tree.nodes.map((b) => b.message?.text)).toEqual(["hello", "hi", "continue", "left", "right", "other"])
  // Active session's spine ("hello" -> "hi" -> "left") stays straight in a single column,
  // while sibling branches expand on both sides without overlapping.
  const spineCol = tree.active!.column
  expect(tree.nodes[0].column).toBe(spineCol)
  expect(tree.nodes[1].column).toBe(spineCol)
  const childCols = tree.nodes[1].children.map((b) => b.column)
  expect(new Set(childCols).size).toBe(4)
  expect(childCols.some((c) => c < spineCol)).toBe(true)
  expect(childCols.some((c) => c > spineCol)).toBe(true)
  expect(tree.active?.message?.id).toBe("b2")
  expect(tree.rows).toBe(3)
})

test("after an invisible step the last visible bubble is the parent", () => {
  const root = branch("a", ["question", "", "later"])
  const child = branch("b", ["question", "", "answer"], "a", 1)
  child.edge!.anchor = { kind: "message", store: "legacy", messageID: "a1", side: "after" }
  const tree = forkTree([child, root], "b")
  expect(tree.nodes).toHaveLength(3)
  expect(tree.active?.parent?.message?.text).toBe("question")
})

test("empty copy remains reachable, and a context seed keeps its own messages", () => {
  const root = branch("a", ["one", "two", "three"])
  const copy = branch("b", ["one", "two"], "a")
  const seed = branch("c", ["one"], "a")
  seed.edge!.strategy = "context-seed"
  const tree = forkTree([root, copy, seed], "b")
  expect(tree.active?.branch.node.id).toBe("b")
  expect(tree.active?.message).toBeUndefined()
  expect(tree.nodes.at(-1)?.message?.id).toBe("c0")
})

test("omits deleted branches while keeping surviving descendants connected", () => {
  const root = branch("a", ["one", "two"])
  const deletedLeaf = branch("b", [], "a")
  deletedLeaf.node.access = "deleted"
  const deletedMid = branch("c", [], "a")
  deletedMid.node.access = "deleted"
  const child = branch("d", ["after-deleted"], "c")
  const tree = forkTree([root, deletedLeaf, deletedMid, child], "a")
  expect(tree.nodes.map((n) => n.branch.node.id)).toEqual(["a", "a", "d"])
  expect(tree.nodes[2].parent?.message?.text).toBe("two")
})
