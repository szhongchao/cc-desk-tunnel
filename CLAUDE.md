# CLAUDE.md

本仓库是 [sun168567/cc-desk-tunnel](https://github.com/sun168567/cc-desk-tunnel) 的**私有二次开发副本**。
我的改动**不合并回上游**：上游出新版本时，重新拉取最新代码，再把我的改动移植过去。
所以这里写代码的第一原则是：**改动集中、侵入小、好移植**（见文末「二次开发规则」）。

上游自己的约定在 `docs/development.md`，与本文件冲突时以本文件为准（例如上游要求走 PR 合入 main，这里不适用）。

---

## 1. 项目是什么

把「运行 Claude Code 的机器」和「放项目、执行命令的电脑」分开：

```text
Windows / macOS / Linux 电脑：桌面客户端（Electron）+ 回环 sshd + PowerShell 7 / Git Bash / 用户 shell + 项目
  │  WSS 控制连接（认证、对话、审批、设置）
  │  WSS 承载连接（其上跑 HTTP/2，每条 SSH 连接是一个 CONNECT 流）
  ▼
Linux 服务端（Docker）：Node 代理服务 ── 官方 Agent SDK ── 未修改的 Claude Code CLI ── 模型
  Claude 原生的 Bash 调 `ssh device-pwsh / device-bash`，经执行通道回到电脑上执行
```

关键设计（改动前必须知道）：
- **不改 Claude Code 本体、不做执行 MCP**：靠在系统提示词后追加一段（`apps/server/src/session-prompt.ts`）告诉 Claude 用 ssh 操作电脑。
- **审批交给原生 CLI**：服务端只转发 `canUseTool`；唯一补充是 `removal-check.ts`（经 ssh 发出的危险删除也要问）。
- **上下文只有一个权威**：原生会话 ID 绑定代理会话；服务端 SQLite 只是界面事件镜像。
- 客户端渲染页无 Node 权限；Electron 主进程只管连接、本机组件（sshd、后台服务、内置浏览器、MCP 中转）。
- 浏览器 Web 入口与桌面共用同一份 React 页面和 `ProxyClient`，由服务端在同一端口提供。

详细：`docs/architecture.md`、`docs/native-runtime.md`、`apps/server/README.md`、`apps/desktop/README.md`。

## 2. 仓库结构

npm workspaces，共用根目录 `package-lock.json`，**只用 npm**（`npm ci`），Node **24.x**（`engines: >=24 <25`）。

| 目录 | 内容 |
| --- | --- |
| `apps/server` | Linux 服务端。Node 24 **直接运行 .ts（可擦除类型）**，无构建步骤。入口 `src/main.ts`，编排在 `src/server.ts`；`claude.ts`(SDK 驱动)、`tunnel.ts`(执行通道)、`session-prompt.ts`(追加提示词)、`updates.ts`(跟随发布/自升级)、`store.ts`(SQLite)、`web-*.ts`(浏览器入口)、`plugins*.ts`、`native-*.ts`(终端/账号/设置) |
| `apps/desktop` | 客户端。`src/` 是 React 19 + Vite 8 渲染页（入口 `App.tsx`，`client.ts`=ProxyClient，`help-content.ts`=帮助结构，`HelpFigures.tsx`=帮助示意图）；`electron/` 是主进程（`main.cjs`、`preload.cjs`、`proxy-bridge.mjs`、`tunnel-carrier.mjs`、`windows-ssh.mjs`/`posix-ssh*.mjs`、`bg-*`、`browser-*`、`mcp-*`、各种 `*.ps1`）；`test/` 是 Playwright UI 测试，`test-main/` 是主进程 node:test |
| `apps/cli` | 终端客户端 `ccdt`（纯 .mjs），打包时把依赖捆进单个 `ccdt.mjs` |
| `packages/protocol` | 两端共享的 Zod 契约，`PROTOCOL_VERSION`（当前 38）在 `src/index.ts` |
| `packages/i18n` | 全部用户可见文案：`src/locales/<zh-CN|en>/<命名空间>.json`，命名空间在 `src/catalogs.ts` 登记 |
| `scripts/` | 开发、检查、打包、发布脚本（见下） |
| `deploy/` | Docker 镜像（`docker/Dockerfile`、`entrypoint.sh`）、`manage.sh`（服务器上的安装/升级/运维）、安装脚本、部署测试 |
| `docs/` | 跨模块文档；`docs/research/` 是选型调研 |
| `.github/workflows/` | `check.yml`(检查)、`package.yml`(打全部安装包)、`images.yml`(双架构服务端镜像)、`image-latest.yml`、`windows-ssh.yml` |

被 `.gitignore` 忽略、不要提交的：`.local/`（开发凭据、连接文件、打包暂存）、`.tools/`（下载缓存）、`artifacts/`（产物）、`apps/desktop/vendor/`（随包的 OpenSSH/pwsh）、`apps/server/help/`、`node_modules/`、`dist/`。
**注意：`CLAUDE.md` 和 `AGENTS.md` 在上游 `.gitignore` 里**，要让本文件进我的分支需 `git add -f CLAUDE.md`。

## 3. 开发方法

本机是 Windows，shell 用 **PowerShell 7（pwsh）**，所有文本、管道一律 UTF-8。

```powershell
npm ci                    # 安装依赖（不会自动下载 Electron 二进制）
npm run setup:desktop     # 下载并校验 Electron 二进制（桌面开发/打包/UI 测试前必须）
npm run doctor            # 环境自检
```

日常开发：
- `npm run dev`：一条命令同时起**本机模拟服务**（不调真实 Claude）+ Vite 页面，端口默认 8787/5173（占用则顺延），登录信息写到 `.local/dev-connection.json`（token 不打印）。`npm run dev -- --fresh` 清空模拟数据。
- 桌面窗口：`npm run build` 后 `npm run desktop`（源码版默认远程模式，离线调试在登录页选本地模拟）。
- 只起服务端：设 `$env:PROXY_TOKEN`（≥24 字符）后 `npm run server`。真实原生模式需 `PROXY_ADAPTER=claude-code` + TLS 证书等，见 `apps/server/src/config.ts`。
- 部署到自己的 Linux 测试机（非 Docker、普通用户）：`npm run deploy:linux`，读 `.local/deploy.json`（host/username/fingerprint/…），见 `scripts/deploy-linux.mjs`。

提交前检查（与 CI `check.yml` 一致）：

```powershell
npm run check          # 检查 Git 索引里的秘密/私有路径（新文件先 git add）
npm run typecheck
npm run format:check   # prettier；修复用 npm run format
npm test               # node:test：server / i18n / protocol / desktop 主进程 / cli
git diff --check
npm run test:ui        # 动了界面时：会先 npm run build，再跑 Playwright（apps/desktop/test）
npm run test:ui -- custom-send   # 只跑某几个 UI 测试文件；日常按功能选测用 npm run test:focus（见 docs/development.md）
```

编码约定（沿用上游）：
- 一个文件一个职责；`server.ts`、`App.tsx` 只做编排分发，具体处理放具名函数/所属模块。
- 协议事件类型从 `@cc-desk-tunnel/protocol` 引用具名类型；改了协议要两端同步，必要时加 `PROTOCOL_VERSION`。
- **用户可见文字只写 i18n 键**，中文（zh-CN）为源语言，再补 en；改了中文文案后跑 `node scripts/i18n-types.mjs` 更新类型。服务端发给人看的文字用 `phrase('service:…', 参数)`。详见 `docs/i18n.md`。
- 注释写约束和原因，不复述代码。第三方二进制的下载地址、版本、SHA256 写在使用它的脚本里。
- 新功能按上游习惯在帮助里写用法：结构在 `apps/desktop/src/help-content.ts`，文字在 `packages/i18n/src/locales/*/help.json`。

## 4. 构建与打包

**版本号唯一来源：`apps/desktop/package.json` 的 `version`**（服务端、客户端、ccdt 共用，必须是纯 `X.Y.Z`，代码里有正则校验，不能加 `-my.1` 之类的后缀）。产物都在 `artifacts/`。

### 4.1 服务端

服务端没有编译步骤，「构建」= 打一个源码包或 Docker 镜像。

- **服务端程序包**（含同版本 Web 前端 + Markdown 帮助）：
  ```powershell
  npm run package:server                       # 默认输出 .local/cc-desk-tunnel-server.tar.gz
  node scripts/package-server.mjs artifacts/server/cc-desk-tunnel-server-<版本>.tar.gz
  ```
  在服务器上用它升级：`sudo cc-desk-tunnel upgrade --from /path/xxx.tar.gz`（即 `deploy/manage.sh`）。
- **Docker 镜像**（`deploy/docker/Dockerfile`，ubuntu:24.04，多阶段：装 Node+Claude Code → `npm ci --omit=dev` 服务端 → 构建 Web 前端 → 运行层）：
  ```bash
  docker build -f deploy/docker/Dockerfile -t cc-desk-tunnel:local .   # 在 Linux / 服务器上
  sudo bash deploy/test.sh && sudo bash deploy/test-image.sh            # 部署回归（可选）
  ```
  在服务器的部署目录里：`CC_DESK_TUNNEL_BUILD=1 sudo cc-desk-tunnel upgrade`（或 `build` 后 `up`）始终从本地源码构建 `cc-desk-tunnel:local`。
- **改了 Dockerfile、`entrypoint.sh` 或 Node 版本**时把 `deploy/docker/runtime-level` 加一。
- 双架构镜像（amd64+arm64）只在 GitHub Actions `images.yml` 上构建，推到 `ghcr.io/<仓库所有者>/cc-desk-tunnel:X.Y.Z`。

### 4.2 Windows 客户端（x64，必须在 Windows x64 上构建）

```powershell
npm ci
npm run setup:desktop
npm run prepare:windows:package   # 下载并校验 OpenSSH(改名 ccdt-sshd.exe) + PowerShell 7.6 到 apps/desktop/vendor/，缓存于 .tools/
npm run package:windows           # electron-builder → NSIS 安装包；加 -- --dir 只出 win-unpacked
```
产物：`artifacts/windows/CC-Desk-Tunnel-Setup-<版本>-x64.exe` 和 `artifacts/windows/win-unpacked/`。脚本结束时会离线启动打包后的程序跑 `package.spec.ts` 冒烟测试，并打印 SHA256。安装包未签名。安装包里同时带了 `ccdt`。
单独的 ccdt 包：`npm run package:cli`（在哪个系统上跑就打哪个系统的，Windows 同样需要先 `prepare:windows:package`）。

### 4.3 macOS arm64 客户端（必须在 macOS 上构建）

在 Apple Silicon Mac 上：
```bash
npm ci
npm run setup:desktop
npm run package:macos -- --arm64      # 不写架构则按本机；--x64 交叉打 Intel 包（不会启动检查）；--dir 只出 .app
```
产物：`artifacts/macos/CC-Desk-Tunnel-<版本>-mac-arm64.dmg` / `.zip`，`artifacts/macos/mac-arm64/CC Desk Tunnel.app`。ad-hoc 签名、未公证，首次打开需在「隐私与安全」里允许（见 `docs/macos.md`）。macOS 不带 OpenSSH/pwsh，SSH 服务在应用进程里。

**我的 Mac 上的实际做法**（已验证：2026-12-22 在 kerrshi.local 上打出 0.3.33 arm64 包，冒烟检查 PASS）：
- 项目副本在 Mac 的 `~/IdeaProjects/cc-desk-tunnel`。同步代码用 git bundle：Windows 上 `git bundle create .local/repo.bundle HEAD main`，拷到 Mac 后 `git clone -b main <bundle>`，或在已有副本里 `git pull <bundle> <分支>`。
- Mac 系统里的 Node 是 26，项目要求 24：在项目的 `.tools/node` 放便携版 Node 24（`node-v24.x-darwin-arm64.tar.xz`，下载后对照官方 `SHASUMS256.txt` 校验），**不改系统 Node**。`.tools/` 已被 .gitignore 忽略。
- Mac 默认走公司 PAC，连不上 GitHub（Electron、dmgbuild 都从 GitHub 下载）；本机代理在 `127.0.0.1:7890`，只在打包命令里临时设置：
  ```bash
  cd ~/IdeaProjects/cc-desk-tunnel
  export PATH="$PWD/.tools/node/bin:$PATH" \
    HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 \
    https_proxy=http://127.0.0.1:7890 http_proxy=http://127.0.0.1:7890 NODE_USE_ENV_PROXY=1
  npm ci                              # 依赖变了才需要
  npm run setup:desktop               # Electron 版本变了才需要
  npm run package:macos -- --arm64
  ```
- 这台 Mac 磁盘很紧（打包前后只剩 4~8G），一次完整构建约占 2G 多（node_modules ~1G、artifacts ~0.9G）；空间不够时先删 `artifacts/` 和 `.local/macos-package/`。

**没有 Mac 时**：在我自己的 GitHub 仓库 Actions 里手动运行 `package` 工作流（`release` 输入留空），会在 `macos-15`(arm64)、`macos-15-intel`、`windows-2022`、`ubuntu-24.04` 上分别打包并启动检查，产物在该次运行的 Artifacts 里保留 3 天（`macos-arm64`、`windows-x64`、`linux-x64`、`server`、`cli-*`）。

**GitHub 自动打包**：推送 `custom/main` 到我的 fork（只改 .md 除外）时，`.github/workflows/custom-package.yml` 自动打 Windows x64、macOS arm64 安装包和服务端程序包，发布到 fork 的 Releases，标签为 `custom-<上游版本>-<运行序号>`。Windows 和服务端打好就先发布，Mac 包随后补进同一个 Release；GitHub 的 Mac 机器分不到时任务会被取消，在该次运行的页面点 Re-run failed jobs 补上。程序的更新地址仍是上游。

### 4.4 Linux 客户端（deb，x64）

`npm run package:linux`（在 Linux 上）→ `artifacts/linux/*.deb`。

### 4.5 正式发布（上游流程，我一般用不到）

`npm run release` 在 GitHub 上建草稿并触发 `package` 工作流打全部文件。要求 `CHANGELOG.md` 有同版本一节、已登录 `gh`。

## 5. 二次开发版的部署注意（重要）

上游地址 `sun168567/cc-desk-tunnel` 被写死在多处（`apps/server/src/config.ts`、`apps/desktop/electron/release-download.mjs`、`apps/desktop/electron/main.cjs`、`apps/cli/src/upgrade.mjs`、`apps/cli/src/runtime.mjs`、`apps/desktop/src/CcdtDialog.tsx`、`deploy/*.sh|ps1`、`deploy/manage.sh`）。如果不处理，我的定制版会被**自动“升级”回上游官方版**：

1. **服务端关掉跟随发布**：在服务器数据目录的 `config/service.env` 里设 `PROXY_RELEASE_REPO='none'`（或指向我自己发布了 Release 的仓库）。否则服务端会去上游下载同版本/新版本的安装包提供给客户端，甚至把上游新版本装进 `/data/program/<版本>`，容器入口 `entrypoint.sh` 会优先运行数据目录里**比镜像新**的版本。
2. **镜像必须本地构建**：`manage.sh` 默认先拉 `ghcr.io/sun168567/cc-desk-tunnel:<版本>`，版本号相同就会拉到上游镜像。部署我的版本时一律 `CC_DESK_TUNNEL_BUILD=1`（或设 `CC_DESK_TUNNEL_IMAGE` 指向我的镜像仓库）。
3. 部署后检查 `/data/program/current`：若里面是上游装进去的更高版本，删掉该文件或对应目录，确保跑的是镜像里的 `/app`。
4. 给客户端提供我自己的安装包：`sudo cc-desk-tunnel client CC-Desk-Tunnel-Setup-X.Y.Z-x64.exe`（文件名必须是原名格式）。
5. 版本号：保持与所基于的上游版本一致（如 0.3.32），客户端与服务端同一版本。不要随意改大，否则与上游以后的正式版混淆。
6. 不改 `PROTOCOL_VERSION`，除非我的改动确实改了协议且两端一起升级。
7. **基线要选上游的正式版标签（`vX.Y.Z`），不要选 main 上的任意提交**。客户端与服务端能否连接比的是 `packages/protocol/src/index.ts` 的 `PROTOCOL_VERSION`，不是版本号：上游 main 上未发布的提交可能已把协议加一，而版本号还没变，这样打出的客户端连官方同版本的服务端会报“客户端与服务端（X.Y.Z）的版本不一致”。若一定要用 main 上的提交，服务端也必须用同一份代码本地构建。查服务端协议：容器里 `/data/program/<版本>/packages/protocol/src/index.ts` 或镜像的 `/app/packages/protocol/src/index.ts`。

## 6. 二次开发规则（为了方便移植到上游新版本）

Git 布局：
- `origin` 指向上游（或我的 fork），**`main` 只跟随上游、不放我的提交**；我的改动全部在 `custom/main` 分支上，以若干小提交叠在某个上游正式版标签之上（基线记在第 7 节末尾）。
- 每个提交只做一件事，提交说明用中文，开头加 `[custom]` 前缀，正文写清「为什么改、改了哪些上游文件」。
- 上游出新版本时：
  ```bash
  git fetch origin --tags
  git switch main && git merge --ff-only origin/main      # main 跟到上游最新（只作参考）
  git branch custom/main-v<旧版本> custom/main           # 旧分支留作对照
  git rebase --onto v<新版本> v<旧版本> custom/main       # 移到新的正式版标签上；或逐个 cherry-pick [custom] 提交
  ```
  解决冲突后跑完第 3 节的检查，再按第 4 节打包。冲突处优先采用上游新写法，再把我的逻辑补进去。
- 把 `CLAUDE.md` 用 `git add -f` 纳入 `custom/main`。

写代码时：
- **涉及服务端的改动，先让我确认再动手**：凡是要改 `apps/server`、`packages/protocol`、`deploy`，或要更新服务端才能生效的功能，先说明为什么要改服务端、改哪些文件、有没有只改客户端的做法（及效果差别），等我同意后再写代码。能只改客户端就只改客户端。
- **新功能尽量放新文件**（如 `apps/server/src/custom-*.ts`、`apps/desktop/src/Custom*.tsx`、`apps/desktop/electron/custom-*.mjs`），在上游文件里只加最少的挂接点（一个 import + 一处调用），挂接处加注释 `// [custom] <功能名>`，便于移植时 `git grep "\[custom\]"` 找全。
- 文案放**独立的 i18n 命名空间**（如 `custom`），各语言新建 `custom.json`，只在 `packages/i18n/src/catalogs.ts` 加一行；不要往上游大文件（如 `help.json`、`settings.json`）里插内容，除非必须。
- 协议新增事件放 `packages/protocol/src/custom.ts` 再从 `index.ts` 导出，避免改动上游 schema 的现有结构。
- **不做与功能无关的改动**：不重排、不重命名、不批量格式化上游文件，不顺手修上游代码风格，不改 `CHANGELOG.md`、`README*.md`、上游 workflow（除非功能需要）。
- 必须改上游逻辑时，改动尽量局部，并在下面的「改动清单」里登记。
- 测试也放新文件（`apps/server/test/custom-*.test.ts` 等），`npm test` 的通配符会自动包含 `apps/server/test/*.test.ts` 等目录。

## 7. 改动清单（每加一项功能就更新，移植时逐项核对）

| 功能 | 新增文件 | 改动的上游文件（挂接点） | 备注 |
| --- | --- | --- | --- |
| 发送前确认：会话没开 ccdt 终端时弹“将在桌面客户端中执行”（取消 / 确认 / 静默十分钟（确认）） | `apps/desktop/src/CustomDesktopRunConfirm.tsx` | `App.tsx`：`send()` 开头一处 `desktopRunConfirm.confirm()`，渲染处 `{desktopRunConfirm.dialog}` | 静默对本窗口所有会话生效，存 localStorage `ccdt.custom.desktopRunQuietUntil`；上游 UI 测试 `slash-commands.spec.ts`、`request-interruption.spec.ts` 顶部各加了一段 `[custom]` beforeEach 预先静默 |
| 延迟发送：缓存失效前 N 分钟自动发送，失效前 2 分钟仍未发出则放弃并放回输入框；缓存被新一轮刷新时发送时间随之后延；服务端拒绝发送时与定时任务一致，不重试，立即放回输入框并通知（会话忙、未连接才重试）；缓存起点取会话最新一次模型请求的开始（会话事件里最后一个之后有模型回复的 tool.result 或用户消息的时间），一轮进行中每次请求都随之后延，另外每分钟重新计算一次；手里的事件里没有缓存时长（长的一轮占满了客户端拿到的那一页）时按 1 小时算，不额外请求服务端。菜单三项：“缓存失效前10分钟（HH:MM）发送（重复）”、“缓存失效前10分钟（HH:MM）发送”、“5小时额度重置后1分钟（HH:MM）发送”；按住 Shift 点前两项弹窗改“缓存失效前多少分钟”（3 分钟起），按住 Shift 点额度重置项弹窗填“从现在起多少分钟后发送”（1～1440，默认填到额度重置后 1 分钟的分钟数）；不知道重置时间时点该项直接弹此窗（默认 50）。重复项发出后不移除，按“发出时刻 + 缓存时长”算下一次，发出后 1 分钟内不检测，直到用户停止、发送被拒或缓存失效前 2 分钟仍未发出（会话正在跑一轮时不放弃，等这一轮结束后延）；待发条显示“本轮已发送 N 次”，从设定时起算，随待发消息保存，停止后清除。额度重置项取账号额度里 five_hour 的 resetsAt；它和自定义分钟数都是固定时刻，不随缓存后延，到点会话忙或未连接时最多再等 10 分钟（同定时任务），之后放回输入框 | `apps/desktop/src/CustomDelayedSend.tsx` | `App.tsx`：`useDelayedSends`/`scheduleDelayed` 一段（含 `gaveUpNotice`、`hourResetAt(quota)`）（在 `useSchedules` 之后）、`DelayedSendBar` 渲染、给 `<Composer>` 的 `tools` 属性（草稿在 `drafts.ts` 的 `DraftStore` 里，按钮自己订阅，`App.tsx` 用 `drafts.get()` 取）；`Composer.tsx`：新增可选属性 `tools` 并渲染在停止/发送按钮前 | 只在窗口开着且已连接时发送；待发消息存 localStorage `ccdt.custom.delayedSends`；正在看的会话按事件精确后延，其他会话按“一轮结束时刻 + 缓存时长”估算 |
| 输入框旁的额度按钮在“5 小时 N%”后显示该窗口的重置时间（本地时间，格式 ` T15:20`） | `apps/desktop/src/CustomQuotaReset.ts`、`apps/desktop/test-main/custom-quota-reset.test.mjs` | `ComposerControls.tsx`：一个 import，按钮文字的 `quota.map` 改为追加 `hourResetSuffix(...)`；上游测试 `live-status.spec.ts:200` 的期望文字改为正则（`[custom]` 注释） | 只加时间，不加日期；按钮的悬停提示不变 |
| 当前会话的默认模型和默认推理强度显示具体值：`Default[Opus 5.6](recommended[中])`；会话还没运行过时不知道强度，显示 `Default[Opus 5.6](recommended)`；手动设了强度时为 `Default[Opus 5.6] 高`；按钮放不下时用短写 `Def[Opus 5.6](rec[中])`；菜单里相应显示“默认[中]”“默认模型[Opus 5.6]” | `apps/desktop/src/CustomDefaultModel.ts`、`apps/desktop/src/CustomDefaultLabel.tsx`、`apps/desktop/test-main/custom-default-model.test.mjs`、`apps/desktop/test/custom-default-model.spec.ts` | `ComposerControls.tsx`：一个 import，`label` 的算法，按钮的最大宽度、按钮里的强度、强度标题和模型列表默认项（均有 `[custom]` 注释） | 只改客户端：模型和强度都取自会话最近一次运行的 `native.session`（强度仅在那次未指定强度时）；还没运行过时模型名取自模型列表 |
| GitHub 自动打包 | `.github/workflows/custom-package.yml` | 无 | 步骤照上游 `package.yml`；移植时对照上游该文件有没有改动 |
| 上面两项的文案 | `packages/i18n/src/locales/{zh-CN,en}/custom.json` | `packages/i18n/src/catalogs.ts` 登记 `custom` 命名空间（4 处 `[custom]`）；`resources.d.ts` 由 `node scripts/i18n-types.mjs` 生成 | |
| 测试 | `apps/desktop/test/custom-send.spec.ts`（18 个用例） | | 跑 UI 测试：`$env:PLAYWRIGHT_CHANNEL='chrome'; npm run test:ui`（本机没装 Playwright 自带浏览器）。完整跑一次约 10 分钟 |

当前基线：上游正式版标签 `v0.3.33`（提交 `9d809f6`，协议 38）。以前基线的同样改动留在本地分支 `custom/main-v0.3.32`（协议 38）、`custom/main-v0.3.30`（协议 36）作对照。
