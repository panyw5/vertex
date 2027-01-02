# Repo

This is Vertex (`panyw5/vertex`). It was split from the OpenCode fork `panyw5/opencode` and is maintained separately.

push ONLY to `panyw5/vertex` (remote `origin`), except for extension releases to `panyw5/open-extensions` as permitted below.

run github action only with `panyw5/vertex`, except for extension releases to `panyw5/open-extensions` as permitted below.

The `opencode` remote (`panyw5/opencode`) is fetch-only for pulling fixes. Never push to it from this repository.

## Extension release exception (panyw5/open-extensions)

- Publishing extensions from `packages/extensions/` to `panyw5/open-extensions` is explicitly allowed.
- For extension releases to `panyw5/open-extensions`, you may push release metadata (`<name>/stable.json`, `<name>/stable.json.sig`, READMEs), create tags and GitHub Releases, and upload extension packages (`.tgz`). Extension source is not synced to the release repository.
- `bun script/extension-publish.ts <name> [--dry-run]` automates this flow (verify clean tree → build → `npm pack` → GitHub Release `<name>-v<version>` → signed `stable.json` → commit + push). Real publishes need `OPENCODE_EXTENSION_SIGNING_KEY`.
- You may run GitHub Actions in `panyw5/open-extensions` to build, test, or publish extensions.
- This exception does not permit pushing the main Vertex project to any repository other than `panyw5/vertex`, or publishing to any other extension repository.

# MANDATORY RULES

There are several Vertex instances:

- installed desktop app (`/Applications/Vertex.app`)
- development electron app for testing (`bun run dev:desktop`)

## Using the development electron app

- Run **frontend** tests using CDP 9223 (Vertex Dev; OpenCode Dev keeps 9222): you can control **electron** app, spawn one if not running
  **VERIFY** if there is electron app running **before** launching
  The dev port can be overridden with `OPENCODE_CDP_PORT`; the helper reads `OPENCODE_CDP_ENDPOINT` (default `http://127.0.0.1:9223`).
- DO NOT shut down the installed Vertex app (`/Applications/Vertex.app`).
- [CRITICAL] Run CDP verification after your edit!!!
- CDP helper (dev renderer only, does not launch or quit apps):
  ```
  bun packages/desktop/scripts/cdp.ts targets
  bun packages/desktop/scripts/cdp.ts info
  bun packages/desktop/scripts/cdp.ts eval 'document.title'
  bun packages/desktop/scripts/cdp.ts click 'New session'
  bun packages/desktop/scripts/cdp.ts screenshot /tmp/vertex-cdp.png
  ```
- TRAP: never call `window.api.browser.acquireDisplay()` / `updateDisplay()` / `releaseDisplay()` over CDP. The renderer's browser panel owns a display lease; acquiring steals it and releasing zeroes it, so every subsequent frontend frame is rejected as stale and web pages navigate but never show. Verify with `getDisplayState()`/`getState()`/`capturePreview()` or the desktop main-process logs instead. Recovery if poisoned: `location.reload()`.

## Keybinds are user-configurable — never assume source defaults

Keybinds registered in code (e.g. `keybind: "mod+shift+s"` in `pages/layout.tsx`) are DEFAULTS only.
The user can remap any command in Settings, and this machine has (e.g. `session.new` → `mod+n`, `sidebar.toggle` → `mod+[`).

- Effective keybind = `settings.keybinds[commandId] ?? source default` (resolved by `bind()` in `packages/app/src/context/command.tsx`).
- BEFORE dispatching keyboard shortcuts over CDP (or reasoning about "why did shortcut X do nothing"), read the actual overrides:
  ```
  bun packages/desktop/scripts/cdp.ts eval 'window.api.storeGet("default.dat", "settings.v3").then(v => JSON.parse(v).keybinds)'
  ```
  Without a running app, read the store file directly: `~/Library/Application Support/io.github.panyw5.vertex/default.dat` (installed app) or `io.github.panyw5.vertex.dev/default.dat` (dev app), key `settings.v3` → `keybinds`.
- A value of `"none"` means the command is deliberately unbound (this machine unbinds e.g. `prompt.focus`, `agent.cycle`, `common.goBack`).
- Desktop persistence goes through the Electron IPC bridge (`window.api.storeGet/storeKeys`), NOT localStorage — localStorage is a dead end.
- TRAP: the persisted command catalog (`command.catalog.v1`, stored in `opencode.global.dat`, not `default.dat`) lists DEFAULT keybinds only, never user overrides. Do not trust it for actual bindings.
- A remapped- or unbound-command keypress dispatches nothing and logs nothing; `mod+x` defaults may legitimately do nothing.

Obey the following rules at all times:

- Read backend logs YOURSELF!!!! You are forbidden to ask user to read backend log for you!!!!
- When fixing bug: ADD LOGS AT EVERY STEP!!!! Never guess; base every debugging conclusion on logged evidence.
- YOU yourself must perform SIDECAR functionality testing. YOU ARE FORBIDDEN to ask user to perform sidecar functionality testing for you!!!!
  - SEND MESSAGES YOURSELF
  - VERIFY RECEIVED MESSAGES YOURSELF
  - ADD LOGS YOURSELF
- If the user provided a project path and a session id: **look up** the session database to understand the actual situation and identify the problem, BEFORE reading and modifying the codebase

## dev:desktop backend caveat

The backend package is `packages/opencode` (there is no `packages/vertex`). `bun run dev:desktop` runs `packages/desktop/scripts/predev.ts`, which rebuilds the sidecar from source (`bun run build --single --skip-install --skip-embed-web-ui` plus `script/build-node.ts` in `packages/opencode`) and then copies `packages/opencode/dist/opencode-darwin-arm64/bin/opencode` into the desktop sidecar folder. Backend changes under `packages/opencode/src` are therefore picked up only when dev:desktop is fully restarted (predev reruns); electron-vite hot reload alone does not rebuild the sidecar.
