import { defineWebExtension, type Disposable, type PanelProps } from "@opencode-ai/extension-kit/web"
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { registerAnswerAction } from "./action"
import { createDraftInsertion, registerComposerAction } from "./composer"
import { extensionID, panelID, rpc, type Formula, type Lookup, type Result } from "./contract"
import { renderFormula } from "./render"
import "katex/dist/katex.min.css"
import "./web.css"

type Request = Lookup & { directory: string }
type ReadResult = (request: Request, signal: AbortSignal) => Promise<Result | null>
type Load = { status: "loading" | "error" } | { status: "ready"; result: Result | null }

function FormulaEntry(props: { formula: Formula; index: number; draft: ReturnType<typeof createDraftInsertion> }) {
  const html = createMemo(() => renderFormula(props.formula))
  const [copyStatus, setCopyStatus] = createSignal<"idle" | "copying" | "copied" | "manual">("idle")
  const number = () => String(props.index + 1).padStart(2, "0")
  const insertStatus = () => props.draft.status(props.formula)
  let source!: HTMLPreElement
  let mounted = true
  let reset: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    mounted = false
    clearTimeout(reset)
  })

  async function copy() {
    if (copyStatus() === "copying") return
    clearTimeout(reset)
    setCopyStatus("copying")
    try {
      await navigator.clipboard.writeText(props.formula.latex)
      if (!mounted) return
      setCopyStatus("copied")
      reset = setTimeout(() => setCopyStatus("idle"), 1800)
    } catch {
      if (!mounted) return
      source.focus({ preventScroll: true })
      const selection = source.ownerDocument.getSelection()
      const range = source.ownerDocument.createRange()
      range.selectNodeContents(source)
      selection?.removeAllRanges()
      selection?.addRange(range)
      setCopyStatus("manual")
    }
  }

  return (
    <li class="fe-entry">
      <span class="fe-number" aria-hidden="true">
        {number()}
      </span>
      <div class="fe-entry-content">
        <div class="fe-entry-head">
          <h2>
            第 {props.index + 1} 条 · {props.formula.kind === "display" ? "块级公式" : "行内公式"}
          </h2>
          <div class="fe-entry-actions">
            <Show when={props.draft.available()}>
              <button
                type="button"
                class="fe-button fe-insert"
                aria-label={`插入草稿：第 ${props.index + 1} 条公式`}
                disabled={props.draft.pending()}
                onClick={() => void props.draft.insert(props.formula)}
              >
                {insertStatus() === "pending" ? "插入中…" : "插入草稿"}
              </button>
            </Show>
            <button
              type="button"
              class="fe-button"
              aria-label={`复制第 ${props.index + 1} 条公式的 LaTeX`}
              disabled={copyStatus() === "copying"}
              onClick={copy}
            >
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                stroke-width="1.3"
                aria-hidden="true"
              >
                <rect x="5" y="5" width="8" height="9" rx="1.3" />
                <path d="M10 3H3.7A1.7 1.7 0 0 0 2 4.7V11" />
              </svg>
              {copyStatus() === "copied" ? "已复制" : "复制 LaTeX"}
            </button>
          </div>
        </div>
        <Show when={html()} fallback={<p class="fe-preview-note">这条公式无法预览，仍可复制下方源码。</p>}>
          {(markup) => <div class="fe-preview" role="group" aria-label="公式预览" tabIndex={0} innerHTML={markup()} />}
        </Show>
        <pre ref={source} class="fe-source" aria-label="LaTeX 源码" tabIndex={0}>
          <code>{props.formula.latex}</code>
        </pre>
        <div role="status" class={copyStatus() === "manual" ? "fe-copy-note" : "fe-visually-hidden"}>
          {copyStatus() === "manual"
            ? "无法写入剪贴板。请手动复制已选中的源码。"
            : copyStatus() === "copied"
              ? "LaTeX 已复制。"
              : ""}
        </div>
        <div role="status" class={insertStatus() === "error" ? "fe-insert-note" : "fe-visually-hidden"}>
          {insertStatus() === "error"
            ? "无法插入草稿。请确认输入框可编辑后重试，或复制源码。"
            : insertStatus() === "inserted"
              ? "公式已插入草稿。"
              : ""}
        </div>
      </div>
    </li>
  )
}

function PanelNote(props: { title: string; detail: string; retry?: () => void }) {
  return (
    <div class="fe-note" role="status">
      <strong>{props.title}</strong>
      <p>{props.detail}</p>
      <Show when={props.retry}>
        <button type="button" class="fe-button" onClick={() => props.retry?.()}>
          重新加载
        </button>
      </Show>
    </div>
  )
}

function ResultContent(props: { request: Request; read: ReadResult; composer: PanelProps["composer"] }) {
  const draft = createDraftInsertion(() => props.composer)
  const [attempt, retry] = createSignal(0)
  const [load, setLoad] = createSignal<Load>({ status: "loading" })
  createEffect(() => {
    attempt()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setLoad({ status: "loading" })
    void props.read(props.request, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setLoad({ status: "ready", result })
      },
      () => {
        if (!controller.signal.aborted) setLoad({ status: "error" })
      },
    )
  })

  const result = () => {
    const value = load()
    return value.status === "ready" ? value.result : undefined
  }

  return (
    <Switch>
      <Match when={load().status === "loading"}>
        <PanelNote title="正在加载公式" detail="正在读取这轮回答的摘录。" />
      </Match>
      <Match when={load().status === "error"}>
        <PanelNote
          title="公式加载失败"
          detail="可以重新加载，或返回这轮回答重新提取。"
          retry={() => retry((n) => n + 1)}
        />
      </Match>
      <Match when={result() === null}>
        <PanelNote title="摘录已失效" detail="返回这轮回答，再点一次「提取公式」。" />
      </Match>
      <Match when={result()} keyed>
        {(value) => (
          <>
            <div class="fe-summary" role="status">
              <span>
                <b>{value.formulas.length}</b> 条公式
              </span>
              <span>按回答顺序</span>
            </div>
            <Show when={value.truncated}>
              <p class="fe-limit">部分公式超出条数或长度上限，未收录。</p>
            </Show>
            <Show
              when={value.formulas.length > 0}
              fallback={
                <PanelNote
                  title={value.truncated ? "没有可显示的公式" : "没有找到公式"}
                  detail={
                    value.truncated
                      ? "超出长度上限的公式未收录。"
                      : "这里只摘录带 LaTeX 定界符的公式；代码和金额不会收录。"
                  }
                />
              }
            >
              <ol class="fe-list" role="list">
                <For each={value.formulas}>
                  {(formula, index) => <FormulaEntry formula={formula} index={index()} draft={draft} />}
                </For>
              </ol>
            </Show>
          </>
        )}
      </Match>
    </Switch>
  )
}

function FormulaPanel(props: { host: PanelProps; read: ReadResult }) {
  const request = createMemo<Request | undefined>((previous) => {
    const directory = props.host.directory()
    const sessionID = props.host.sessionID()
    const turnID = props.host.key?.()
    const resultID = props.host.state().resultID
    if (!directory || !sessionID || !turnID) return undefined
    if (
      previous?.directory === directory &&
      previous.sessionID === sessionID &&
      previous.turnID === turnID &&
      previous.resultID === resultID
    ) {
      return previous
    }
    return { directory, sessionID, turnID, resultID }
  })

  return (
    <section class="fe-panel" aria-label="公式摘录" lang="zh-CN">
      <div class="fe-sheet">
        <header class="fe-header">
          <h1>公式摘录</h1>
          <p>来自这轮回答的 LaTeX</p>
        </header>
        <Show
          when={request()}
          keyed
          fallback={<PanelNote title="无法定位这轮回答" detail="请在回答下点击「提取公式」打开摘录。" />}
        >
          {(value) => <ResultContent request={value} read={props.read} composer={props.host.composer} />}
        </Show>
      </div>
    </section>
  )
}

export default defineWebExtension({
  id: extensionID,
  apiVersion: 1,
  activate(context) {
    const call = rpc.bind(context.rpc)
    const read: ReadResult = async ({ directory, ...lookup }, signal) =>
      call("getFormulas", lookup, { directory, signal })
    const panel = context.panels.register({
      id: panelID,
      component: (props) => <FormulaPanel host={props} read={read} />,
    })
    const registrations: Disposable[] = [panel]
    function dispose() {
      while (registrations.length) registrations.pop()?.dispose()
    }
    try {
      const answer = registerAnswerAction(context)
      if (answer) registrations.push(answer)
      const composer = registerComposerAction(context)
      if (composer) registrations.push(composer)
    } catch (error) {
      dispose()
      throw error
    }
    return dispose
  },
})
