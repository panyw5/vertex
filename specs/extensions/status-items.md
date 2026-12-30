# 扩展状态项（标题栏）

借鉴思源插件系统的 `addTopBar` / `addStatusBar`：给扩展一个常驻、轻量的入口。保持 OpenCode 的原则：扩展声明，宿主绘制，扩展只提供文字和状态，不接触 DOM。

类型以 [`packages/extension-kit/src/web.ts`](../../packages/extension-kit/src/web.ts) 中的 `StatusItemState`、`StatusItemHandle`、`StatusItemContribution`、`ExtensionContext.statusItems` 为准。

## 1. 位置

标题栏右侧的挂载区 `opencode-titlebar-right`（`packages/app/src/components/titlebar.tsx`）。标题栏全局可见，位于 `ExtensionHostProvider` 之内，宿主直接渲染，不经由扩展传入元素。

## 2. 清单

```json
"statusItems": [
  { "id": "kernels", "title": "WolframScript 内核", "command": "show-kernels" }
]
```

- `id`：在 `statusItems` 内独立去重。
- `title`：非空，用作无障碍标签和以后的显示设置。
- `icon`：可选。
- `command`：可选，必须是同一扩展 `commands` 里声明过的 id，否则清单校验失败。
- 每个扩展最多 4 条。
- 不新增激活事件，不新增权限。

## 3. Web API

```ts
const item = ctx.statusItems?.register({ id: "kernels" })
item?.update({ text: "WLS 2", tooltip: "a.wls：运行中\nb.wls：空闲", tone: "info" })
item?.update({ text: "", visible: false }) // 隐藏
item?.dispose()
```

- 未在清单声明的 id 拒绝注册；同一 id 重复注册拒绝。
- `update` 前不显示。`text` 去掉首尾空白后为空时视为隐藏。
- 扩展停用、卸载、进入安全模式或连接切换时，宿主移除状态项；旧句柄的 `update` 静默无效。

## 4. 宿主绘制

- 状态项只在扩展已激活后出现。宿主不会为显示状态项而激活扩展；需要开机即显示的扩展自行声明 `onStartup`。
- 每项是一个小按钮：可选的色调圆点 + 文字。文字最多 24 个字符、最大宽度 160px，超出截断；提示文本最多 500 个字符，纯文本，保留换行。
- 色调映射到现有设计变量：`neutral`（无圆点）、`info`、`success`、`warning`、`error`。
- 有 `command` 时，点击执行该命令，命令收到 `source: "status"` 和冻结的命令上下文（与命令面板路径相同，经同一个占位/懒激活处理）；没有 `command` 时按钮不可点击，只显示提示。
- 排序：按扩展显示名，扩展内按清单顺序。全局最多显示 6 项，超出的不显示并记日志。

## 5. 首个使用者：WLS REPL

- 服务端新增 RPC `kernel.list`，返回 `Array<{ path, status }>`。
- Web 端在激活时注册状态项：先调用 `kernel.list` 取得初始状态，再订阅已有的内核事件 `MESSAGE_EVENT` 增量更新。
- 显示：没有内核时隐藏；否则显示 `WLS <数量>`。色调取最严重的状态：`error` → error，`running`/`paused` → warning，`starting` → info，全部空闲 → success。提示列出每个文件名和状态。
- 不设点击命令，避免误触停止内核。

## 6. 命令来源

`CommandSource` 新增 `"status"`。旧扩展忽略未知来源即可。
