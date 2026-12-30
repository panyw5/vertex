# 扩展右键菜单与命令上下文

借鉴思源插件系统的 `emitOpenMenu`（菜单打开时让插件追加条目，`isCurrent()` 丢弃过期结果）和 `commandAdapter`（按焦点位置把上下文传给命令）。保持 OpenCode 的原则：扩展声明，宿主渲染，扩展只提供行为。本文已吸收 Kiro（契约与兼容性）和 Antigravity（前端实现）的评审意见。

类型定义以 [`packages/extension-kit/src/web.ts`](../../packages/extension-kit/src/web.ts) 中的 `CommandContext`、`MenuTarget`、`MenuInvocation`、`MenuAction` 为准。

## 1. 首版范围

| 目标 | 菜单 | 文件 |
|---|---|---|
| `file` | 文件标签页 | `packages/app/src/components/session/session-sortable-tab.tsx` |
| `file` | 回答中的文件链接 | `packages/app/src/pages/session.tsx`（`fileLinkMenu`） |
| `file` | 回合改动的文件卡片 | `packages/app/src/pages/session/timeline/message-timeline.tsx` |
| `session` | 侧栏会话条目 | `packages/app/src/pages/layout/sidebar-items.tsx` |
| `session` | 会话标签页（不含草稿和页面标签） | `packages/app/src/components/session/session-tabs-bar.tsx` |

不做：文件树（目前没有右键菜单）、选中文本、命令上下文里的选区和光标。以后作为新目标或可选字段加入，均保持兼容。

## 2. 清单

```json
"menus": [
  { "id": "copy-relative", "title": "复制相对路径", "icon": "copy", "targets": ["file"] }
]
```

- 字段沿用 `ActionContribution`：`id`、`title`（非空）、`icon?`，另加 `targets`。
- `targets` 在 schema 层是字符串数组，长度 1 至 4，**不用严格枚举**，这样旧宿主遇到新目标值时不会拒绝整份清单。重复值报错；未知值只记警告，写入 `Info.warnings`，警告码 `menus.target:<值>`，宿主忽略该值。
- 每个扩展最多 16 条。`id` 在 `menus` 内独立去重，与 `answerActions`、`composerActions` 一样不并入 `fileViewers`/`commands`/`panels`/`completions` 的共享命名空间。
- 不新增激活事件。点击时懒激活，与回答操作一致。
- 没有 web 部分（或 web 部分因版本不受支持被跳过）的扩展，宿主不显示其菜单条目。
- 不新增权限。回答操作已在无权限声明的情况下提供目录、会话 ID 和回答正文，菜单目标敏感度更低。扩展若拿路径通过 RPC 读文件，服务端应声明 `fs:read`（声明不强制，与现有规则一致）。

## 3. 菜单目标

- `directory` 为绝对路径；`path` 相对 `directory`，分隔符统一为 `/`。
- 文件链接指向 `directory` 之外时，不显示扩展分组。
- `line`、`endLine` 从 1 开始。
- 会话目标只给 `directory` 和 `sessionID`，不给标题。

## 4. 宿主行为

1. 每个菜单末尾追加“扩展”分组，只列出已启用、状态为 ready、带 web 部分、且声明了该目标的条目。列表只读清单，不激活扩展。
2. 同一扩展在同一菜单里有 2 条及以上时，折叠为以扩展名称命名的子菜单。扩展之间按名称排序，扩展内部按清单顺序。
3. 菜单打开时捕获目标快照。选择时按“目标仍然存在”判断是否过期，而不是按“是否为当前焦点”（侧栏可以操作别的目录的会话）：
   - 文件标签页：连接未变，标签页仍在。
   - 文件链接：连接、目录、会话未变。
   - 回合改动卡片：连接、目录、会话未变，文件仍在该回合改动中。
   - 侧栏会话、会话标签页：连接未变，会话仍存在且未归档；会话标签页还要求仍在标签栏中。
4. 执行复用 `createActionManager`：同一目标去重、停用或卸载时取消、迟到结果丢弃、失败弹出提示。菜单关闭后不显示忙碌状态。
5. 扩展不能读写宿主菜单 DOM，不能拦截、改写或隐藏宿主自带的菜单项。

## 5. 命令上下文

- `run(source?, context?)` 的第二个参数可选，旧扩展不受影响。
- 会话页（`pages/session.tsx`，随路由卸载）向宿主发布焦点读取器；保活但隐藏的会话页不得发布。命令触发时，宿主在 `onSelect` 入口**同步**取快照并冻结，然后才懒激活扩展，避免等待激活期间切换页面导致上下文漂移。
- `file` 只在文件预览面板显示文件标签页时提供。
- `source: "menu"` 指宿主的命令菜单，扩展右键菜单条目不经由命令调用。
