# 草稿操作与插入文本

Web API v1 的可选能力。用户可以从输入框工具栏的「草稿操作」菜单插入模板，也可以在活动侧栏面板中把结果插回草稿。两者共用编辑器的纯文本插入接口，发送仍由用户确认。

## 声明与注册

在扩展的 `opencode.contributes` 中加入如下声明。`id` 在该扩展的草稿操作中唯一；`title` 是非空菜单名称，`icon` 可选。宿主按清单展示菜单，在用户选择时激活扩展。

```json
{
  "composerActions": [{ "id": "insert-formula-template", "title": "插入公式模板" }]
}
```

在 Web 扩展 `activate(ctx)` 内注册，返回值为 `Disposable`。旧宿主可通过可选链跳过该功能。

```ts
ctx.composerActions?.register({
  id: "insert-formula-template",
  async run({ composer }) {
    await composer.insertText("$$\nE = mc^2\n$$")
  },
})
```

`run` 还接收 `directory`、`sessionID` 和 `signal`。新草稿的 `sessionID` 可能为空。需要异步计算时将 `signal` 传给 RPC，等待 `insertText` 完成后再结束 `run`。宿主只提供写入入口，扩展无需读取用户草稿。

## 两种调用时机

- **菜单操作**：选择操作时捕获编辑器及选区，调用期间限写一次。若等待过程中用户更改草稿或切换会话，旧调用失效。用户可以重新定位光标再触发操作。
- **会话面板**：在「插入草稿」按钮的点击处理函数中调用 `await props.composer.insertText(text)`。先检测 `props.composer`，它在旧宿主上可能缺失。每次调用使用面板所属会话当前可用的输入框和选区。面板关闭、切换或停用后应丢弃旧句柄。

文本长度为 1 至 65,536 个 UTF-16 代码单元，禁止 NUL，换行归一为 LF。插入替换选中的文本，选区折叠时在光标处写入。用户可以单独撤销这次操作。Shell 模式、阅读模式、输入法组字和编辑器不可用时拒绝写入。

错误处理：`AbortError` 表示调用失效，`DraftChangedError` 表示需要重新选择插入位置，`ComposerUnavailableError` 表示当前编辑器不可写，参数不合法抛出 `TypeError`。菜单由宿主显示失败提示，面板自行保留结果和重试入口。

参见 [SDK 类型](./src/web.ts) 与 [公式摘录示例](../extensions/formula-extractor/README.md)。HTTP 接口只传递声明，草稿写入留在渲染进程内。
