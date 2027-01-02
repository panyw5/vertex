import path from "node:path"
import { Effect, Layer } from "effect"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { LSP } from "@/lsp/lsp"
import { Permission } from "@/permission"
import { Reference } from "@/reference/reference"
import { Instruction } from "@/session/instruction"
import type { Session } from "@/session/session"
import { ReadTool } from "@/tool/read"
import type { Tool } from "@/tool/tool"

export const childReadLayer = Layer.mergeAll(
  AppFileSystem.defaultLayer,
  Layer.mock(LSP.Service, { touchFile: () => Effect.void }),
  Layer.mock(Reference.Service, { ensure: () => Effect.void, contains: () => Effect.succeed(false) }),
  Layer.mock(Instruction.Service, { resolve: () => Effect.succeed([]) }),
  Permission.defaultLayer,
)

export const readFromChild = Effect.fn("LaunchDirectoryTest.readFromChild")(function* (
  child: Session.Info,
  context: Tool.Context,
  directory: string,
) {
  const file = path.join(directory, "scope.txt")
  yield* Effect.promise(() => Bun.write(file, "approved child directory\n"))
  const permission = yield* Permission.Service
  const rules = Permission.fromConfig({ external_directory: "deny", read: "allow" })
  const tool = yield* (yield* ReadTool).init()
  return yield* tool.execute({ filePath: file }, {
    ...context,
    sessionID: child.id,
    ask: (req) => permission.ask({
      ...req,
      sessionID: child.id,
      agent: { name: child.agent ?? "fixture", plan: false, rules },
      enforced: child.permission,
      ruleset: Permission.merge(rules, child.permission ?? []),
    }).pipe(Effect.orDie),
  }).pipe(Effect.timeout("1 second"))
})
