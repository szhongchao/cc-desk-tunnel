# CLAUDE.md

本仓库是 [sun168567/cc-desk-tunnel](https://github.com/sun168567/cc-desk-tunnel) 的私有二次开发副本。我的改动不合并回上游：上游出新版本时，把我的改动移植到新版本上。所以写代码的第一原则是**改动集中、侵入小、好移植**。

上游的约定在 `docs/development.md`，与本文件冲突时以本文件为准（例如上游要求走 PR 合入 main，这里不适用）。

按需阅读：

| 要做的事 | 先读 |
| --- | --- |
| 改已有的定制功能、移植到上游新版本 | `docs/custom/changes.md`：改动清单、当前基线、移植步骤 |
| 打包、部署、排查“被升级回上游” | `docs/custom/packaging.md` |
| 改架构或执行通道 | `docs/architecture.md`、`docs/native-runtime.md`、各模块的 `README.md` |
| 改文案 | `docs/i18n.md` |
| 选要跑的测试 | `docs/development.md` 的「日常选测」 |

## 项目是什么

把「运行 Claude Code 的机器」和「放项目、执行命令的电脑」分开：

```text
Windows / macOS / Linux 电脑：桌面客户端（Electron）+ 回环 sshd + PowerShell 7 / Git Bash / 用户 shell + 项目
  │  WSS 控制连接（认证、对话、审批、设置）
  │  WSS 承载连接（其上跑 HTTP/2，每条 SSH 连接是一个 CONNECT 流）
  ▼
Linux 服务端（Docker）：Node 代理服务 ── 官方 Agent SDK ── 未修改的 Claude Code CLI ── 模型
  Claude 原生的 Bash 调 `ssh device-pwsh / device-bash`，经执行通道回到电脑上执行
```

改动不能破坏的设计：

- 不改 Claude Code 本体，也不做执行 MCP：靠追加的系统提示词（`apps/server/src/session-prompt.ts`）告诉 Claude 用 ssh 操作电脑。
- 审批交给原生 CLI，服务端只转发 `canUseTool`。唯一的补充是 `removal-check.ts`：经 ssh 发出的危险删除也要问。
- 上下文只有一个权威：原生会话 ID 绑定代理会话，服务端 SQLite 只是界面事件的镜像。
- 客户端渲染页没有 Node 权限；Electron 主进程只管连接和本机组件（sshd、后台服务、内置浏览器、MCP 中转）。
- 浏览器入口与桌面共用同一份 React 页面和 `ProxyClient`，由服务端在同一端口提供。

## 仓库结构

npm workspaces，共用根目录的 `package-lock.json`。只用 npm，Node 24.x。

| 目录 | 内容 |
| --- | --- |
| `apps/server` | Linux 服务端。Node 直接运行 `.ts`（只能用可擦除的类型），没有构建步骤。入口 `src/main.ts`，编排 `src/server.ts`，SDK 驱动 `claude.ts`，执行通道 `tunnel.ts`，存储 `store.ts` |
| `apps/desktop` | 客户端。`src/` 是 React + Vite 渲染页（入口 `App.tsx`，`client.ts` 是 ProxyClient）；`electron/` 是主进程；`test/` 是 Playwright 界面测试，`test-main/` 是 node:test 单元测试 |
| `apps/cli` | 终端客户端 `ccdt`（纯 `.mjs`） |
| `packages/protocol` | 两端共享的 Zod 契约，`PROTOCOL_VERSION` 在 `src/index.ts` |
| `packages/i18n` | 全部用户可见文案，`src/locales/<zh-CN\|en>/<命名空间>.json`，命名空间在 `src/catalogs.ts` 登记 |
| `scripts/`、`deploy/` | 开发、检查、打包脚本；Docker 镜像与服务器运维脚本 `manage.sh` |

`.local/`（开发凭据、暂存）、`.tools/`、`artifacts/`、`apps/desktop/vendor/`、`apps/server/help/` 是被忽略的本机文件，不提交。`CLAUDE.md` 也在上游的 `.gitignore` 里，但本分支已跟踪它，照常提交即可。

## 二次开发规则

- **涉及服务端的改动，先让我确认再动手。** 凡是要改 `apps/server`、`packages/protocol`、`deploy`，或要更新服务端才能生效的功能，先说明为什么要改服务端、改哪些文件、有没有只改客户端的做法（及效果差别），等我同意后再写代码。能只改客户端就只改客户端。
- **新功能放新文件**，如 `apps/desktop/src/Custom*.tsx`、`apps/desktop/electron/custom-*.mjs`、`apps/server/src/custom-*.ts`。上游文件里只加最少的挂接点（一个 import、一处调用），并注释 `// [custom] <功能名>`，移植时用 `git grep "\[custom\]"` 找全。
- 必须改上游逻辑时，改动尽量局部。
- **不做与功能无关的改动**：不重排、不重命名、不批量格式化上游文件，不顺手修上游的代码风格。`CHANGELOG.md`、`README*.md` 和上游 workflow 只在功能需要时才改。
- 文案放 `custom` 命名空间（`packages/i18n/src/locales/*/custom.json`），不往上游的文案文件里加。上游要求新功能写进应用内帮助（`help.json`），定制功能不写，除非我要求。
- 新增协议事件放 `packages/protocol/src/custom.ts`，再从 `index.ts` 导出。只有确实改了协议且两端一起升级时，才改 `PROTOCOL_VERSION`。
- 测试放新文件：`apps/desktop/test/custom-*.spec.ts`、`apps/desktop/test-main/custom-*.test.mjs`、`apps/server/test/custom-*.test.ts`，`npm test` 和 `npm run test:ui` 会自动包含。
- 增加、修改或撤回定制功能时，在同一个提交里更新 `docs/custom/changes.md`。

编码约定（沿用上游）：

- 一个文件一个职责；`server.ts`、`App.tsx` 只做编排分发。
- 用户可见的文字只写 i18n 键。中文是源语言，再补 en；改了中文后跑 `node scripts/i18n-types.mjs`。服务端发给人看的文字用 `phrase('service:…', 参数)`。
- 协议事件类型从 `@cc-desk-tunnel/protocol` 引用具名类型。
- 注释写约束和原因，不复述代码。
- 第三方二进制的下载地址、版本、SHA256 写在使用它的脚本里。

## Git

- `origin` 是上游，`fork` 是我的仓库。`main` 只跟随上游，不放我的提交；我的改动都在 `custom/main` 上，叠在某个上游正式版标签之上。
- 每个提交只做一件事。提交说明用中文，以 `[custom]` 开头，正文写清为什么改、改了哪些上游文件。
- 推送 `custom/main` 到 `fork` 会触发自动打包，并发布到 fork 的 Releases（只改 `.md` 时不会）。

## 开发与检查

本机是 Windows，用 PowerShell 7，文本和管道一律 UTF-8。

```powershell
npm ci                    # 安装依赖，不含 Electron 二进制
npm run setup:desktop     # 下载 Electron；桌面开发、打包、界面测试前需要
npm run dev               # 本机模拟服务（不调真实 Claude）+ Vite 页面；加 -- --fresh 清空模拟数据
npm run build; npm run desktop   # 源码版桌面窗口；离线调试在登录页选本地模拟
```

- `npm run dev` 默认用端口 8787 / 5173（占用则顺延），登录信息在 `.local/dev-connection.json`。
- 只起服务端：设 `$env:PROXY_TOKEN`（至少 24 字符）后 `npm run server`；接真实 Claude 的配置见 `apps/server/src/config.ts`。
- 部署到我的 Linux 测试机（非 Docker）：`npm run deploy:linux`，读 `.local/deploy.json`。

提交前：

```powershell
npm run check             # 查 Git 索引里的秘密和私有路径，新文件先 git add
npm run typecheck
npm run format:check      # 修复用 npm run format
npm test                  # 在 PowerShell 里跑：Git Bash 里会因找不到 pwsh、tar 不同而误报失败
git diff --check
```

动了界面时再跑界面测试。本机没装 Playwright 自带的浏览器，要用 Chrome：

```powershell
$env:PLAYWRIGHT_CHANNEL = 'chrome'
npm run test:ui -- custom-send    # 只跑相关文件；不带参数是全部，约 10 分钟
```

不要在同一目录同时跑两次界面测试。模拟服务上通过不等于真实 Claude 上可用：功能依赖 Claude Code 或 SDK 返回的某个字段时，先确认真实运行里有这个字段，汇报时说明验证到了哪一步。
