# 公式摘录

扩展 ID：`opencode.formula-extractor`。在回答下点击「提取公式」，会在会话侧栏打开「公式摘录」。条目保留回答中的出现顺序和重复项。每条可预览、选中和复制 LaTeX 源码；预览失败时源码仍可用。

- 点击「插入草稿」，会在当前会话的输入框插入完整公式，但不会发送。行内公式加上 `\(` 和 `\)`，块级公式用独立的 `\[` 和 `\]` 行包裹；「复制 LaTeX」仍只复制源码。
- 在输入菜单选「插入公式模板」，可插入块级分式 `\frac{a}{b}`。把 `a` 和 `b` 换成所需的分子和分母即可。
- 插入期间不会重复写入。若写入失败，确认输入框可编辑后重试；在侧栏也可以改用复制。

## 本地构建

使用仓库指定的 Bun 版本，在 **`answer-formulas` 工作树根目录**运行 `bun install --frozen-lockfile`。该子包复用仓库已采用的 `marked`（catalog）和 `katex`（`0.16.27`）；若移植到尚未包含此子包的分支，需更新该分支的工作区锁文件。

```sh
cd packages/extensions/formula-extractor
bun run build
bun run typecheck
bun run test
```

产物：`dist/web/index.js`（Web 入口）、`dist/web/index.css`（作用域样式和内嵌 KaTeX 字体）、`dist/server.js`（独立进程的 RPC 入口）。所有产物均在子包目录。KaTeX 不需要访问 CDN。

宿主需要支持[回答操作和会话面板](../../extension-kit/answer-actions.md)与[草稿操作](../../extension-kit/composer-actions.md)。可从工作树根目录定向安装本地包：

```sh
bun run --cwd packages/opencode src/index.ts extension link "$PWD/packages/extensions/formula-extractor"
```

链接命令会修改本地 OpenCode 的扩展注册。插入功能需要宿主提供相应的输入框能力：缺少 `PanelProps.composer` 时隐藏「插入草稿」，仍可预览和复制；缺少 `context.composerActions` 时跳过输入菜单注册。更早的宿主还可能缺少回答操作入口，或过滤、拒绝不支持的清单字段。

**发布前必须调整 `engines.opencode`。** 已发布的 1.18.78 不含这些接口，而开发构建的版本号也基于 1.18.78（宿主比较版本时会去掉预发布后缀）。因此当前的 `>=1.18.78` 只用于本地开发。宿主提升版本号后，应改为首个包含这些接口的正式版本，再打包发布本插件。

## 提取和缓存约定

- 行内支持 `$…$`、`\(…\)`，块级支持 `$$…$$`、`\[…\]`。跳过 Markdown 代码和常见金额；单美元定界符下的纯数字按金额处理，数字公式可用 `\(…\)` 明确标注。不推断未加定界符的公式。返回的源码不含外层定界符和首尾空白。
- `extractFormulas` 从宿主 RPC 上下文取工作区，以 `sessionID`、`turnID` 隔离结果；返回新 `id`。Web 用 `key: turnID` 和 `state: { resultID: id }` 打开或更新同一个面板。
- `getFormulas` 接受同一作用域和可选的 `resultID`。有 ID 时只有精确匹配才返回；刷新后无 ID 时查该轮最新结果。缓存未命中会提示重新提取，与「没有找到公式」区分。
- 每个扩展进程最多保留最近使用的 64 个轮次，各轮仅留最新结果。每次最多收录 80 条，每条最多 4096 UTF-16 代码单元；超长或超量条目会提示。超过 256 Ki 个 UTF-16 代码单元的回答拒绝处理。缓存仅在内存，不保留回答正文，停用时清空。
