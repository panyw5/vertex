import { defineWebExtension } from "@opencode-ai/extension-kit/web"
import { ChartPreview } from "./chart-preview"
import "./web.css"

export default defineWebExtension({
  id: "opencode.chart-fence",
  apiVersion: 1,
  activate(ctx) {
    const registration = ctx.codeFences?.register({ id: "chart", component: ChartPreview })
    return registration ? () => registration.dispose() : undefined
  },
})
