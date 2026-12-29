# 图表预览 · Chart Fence

`opencode.chart-fence` 是一个仅包含 Web 入口的示例扩展。在支持 `codeFences` 的 OpenCode 宿主中，回答完成后可将 `chart` 代码块预览为 SVG。宿主提供「预览 / 源码」切换；输入有误时，图表卡片会指出应修改的字段。

````markdown
```chart
{
  "type": "line",
  "title": "高斯函数",
  "x": [-2, -1, 0, 1, 2],
  "series": [{ "name": "e^{-x^2}", "data": [0.018, 0.368, 1, 0.368, 0.018] }],
  "xLabel": "x",
  "yLabel": "y"
}
```
````

- `type` 支持 `line`（按数组顺序连线）、`scatter`（散点）和 `bar`（按系列并排分组，以零为基线）。
- `x` 为非空的有限数值数组或字符串数组，不混用两种类型。折线、散点的数值横轴保留数值间距；字符串横轴和柱状图横轴按输入顺序等距排列。
- `series` 包含 1 至 8 条系列，每条有非空 `name` 和有限数值数组 `data`；`data` 与 `x` 等长。所有系列合计最多 2,000 个点。`title`、`xLabel` 和 `yLabel` 为可选字符串。
- 仅解析 JSON，不执行代码，不请求网络或文件权限。刻度随容器宽度调整，颜色跟随宿主主题。

## 开发

工作区依赖就绪后，在本目录运行 `bun run typecheck`、`bun run test` 和 `bun run build`。构建产物位于 `dist/web/`。

**发布前：** `engines.opencode` 中的 `>=1.18.78` 是占位下限，需改成首个包含 `codeFences` 接口的 OpenCode 正式版本。旧宿主没有注册接口时，本扩展不会注册预览。
