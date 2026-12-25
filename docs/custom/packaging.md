# 打包与部署（二次开发版）

从 `CLAUDE.md` 拆出，打包、部署或排查“被升级回上游”时阅读。

版本号唯一来源是 `apps/desktop/package.json` 的 `version`，服务端、客户端、ccdt 共用。必须是纯 `X.Y.Z`（代码里有正则校验，不能加后缀）。除另外说明的以外，产物都在 `artifacts/`。

## 服务端

服务端没有编译步骤，「构建」= 打一个源码包或 Docker 镜像。

- **服务端程序包**（含同版本 Web 前端 + Markdown 帮助）：
  ```powershell
  npm run package:server                       # 默认输出 .local/cc-desk-tunnel-server.tar.gz
  node scripts/package-server.mjs artifacts/server/cc-desk-tunnel-server-<版本>.tar.gz
  ```
  在服务器上用它升级（即 `deploy/manage.sh`）。`CC_DESK_TUNNEL_BUILD=1` 不能省，否则会拉取上游同版本的镜像：
  ```bash
  sudo env CC_DESK_TUNNEL_BUILD=1 cc-desk-tunnel upgrade --from /path/xxx.tar.gz
  ```
- **Docker 镜像**（`deploy/docker/Dockerfile`，ubuntu:24.04，多阶段：装 Node+Claude Code → `npm ci --omit=dev` 服务端 → 构建 Web 前端 → 运行层）：
  ```bash
  docker build -f deploy/docker/Dockerfile -t cc-desk-tunnel:local .   # 在 Linux / 服务器上
  sudo bash deploy/test.sh && sudo bash deploy/test-image.sh            # 部署回归（可选）
  ```
  部署目录是 git 检出时，`sudo env CC_DESK_TUNNEL_BUILD=1 cc-desk-tunnel upgrade`（或 `build` 后 `up`）从本地源码构建 `cc-desk-tunnel:local`。部署目录不是 git 检出时，不带 `--from` 的 `upgrade` 会先下载上游最新版覆盖程序，不要用。
- **改了 Dockerfile、`entrypoint.sh` 或 Node 版本**时把 `deploy/docker/runtime-level` 加一。
- 双架构镜像（amd64+arm64）只在 GitHub Actions `images.yml` 上构建，推到 `ghcr.io/<仓库所有者>/cc-desk-tunnel:X.Y.Z`。

## Windows 客户端（x64，必须在 Windows x64 上构建）

```powershell
npm ci
npm run setup:desktop
npm run prepare:windows:package   # 下载并校验 OpenSSH(改名 ccdt-sshd.exe) + PowerShell 7.6 到 apps/desktop/vendor/，缓存于 .tools/
npm run package:windows           # electron-builder → NSIS 安装包；加 -- --dir 只出 win-unpacked
```
产物：`artifacts/windows/CC-Desk-Tunnel-Setup-<版本>-x64.exe` 和 `artifacts/windows/win-unpacked/`。脚本结束时会离线启动打包后的程序跑 `package.spec.ts` 冒烟测试，并打印 SHA256。安装包未签名。安装包里同时带了 `ccdt`。
单独的 ccdt 包：`npm run package:cli`（在哪个系统上跑就打哪个系统的，Windows 同样需要先 `prepare:windows:package`）。

## macOS arm64 客户端（必须在 macOS 上构建）

在 Apple Silicon Mac 上：
```bash
npm ci
npm run setup:desktop
npm run package:macos -- --arm64      # 不写架构则按本机；--x64 交叉打 Intel 包（不会启动检查）；--dir 只出 .app
```
产物：`artifacts/macos/CC-Desk-Tunnel-<版本>-mac-arm64.dmg` / `.zip`，`artifacts/macos/mac-arm64/CC Desk Tunnel.app`。ad-hoc 签名、未公证，首次打开需在「隐私与安全」里允许（见 `docs/macos.md`）。macOS 不带 OpenSSH/pwsh，SSH 服务在应用进程里。

**我的 Mac 上的实际做法**（已验证：2026-12-22 在 kerrshi.local 上打出 0.3.33 arm64 包，冒烟检查 PASS）：
- 项目副本在 Mac 的 `~/IdeaProjects/cc-desk-tunnel`。同步代码用 git bundle：Windows 上 `git bundle create .local/repo.bundle custom/main`，拷到 Mac 后 `git clone -b custom/main <bundle>`，或在已有副本的 `custom/main` 上 `git pull <bundle> custom/main`。要打包的是 `custom/main`，`main` 是上游代码。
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

## Linux 客户端（deb，x64）

`npm run package:linux`（在 Linux 上）→ `artifacts/linux/*.deb`。

## 正式发布（上游流程，我一般用不到）

`npm run release` 在 GitHub 上建草稿并触发 `package` 工作流打全部文件。要求 `CHANGELOG.md` 有同版本一节、已登录 `gh`。

## 部署我的版本

上游地址 `sun168567/cc-desk-tunnel` 写死在服务端配置、客户端下载、ccdt 升级和 `deploy/` 脚本等多处，用 `git grep -l sun168567/cc-desk-tunnel` 查看。不处理的话，我的定制版会被**自动“升级”回上游官方版**：

1. **服务端关掉跟随发布**：在服务器数据目录的 `config/service.env` 里设 `PROXY_RELEASE_REPO='none'`（或指向我自己发布了 Release 的仓库）。否则服务端会去上游下载同版本/新版本的安装包提供给客户端，甚至把上游新版本装进 `/data/program/<版本>`，容器入口 `entrypoint.sh` 会优先运行数据目录里**比镜像新**的版本。
2. **镜像必须本地构建**：`manage.sh` 默认先拉 `ghcr.io/sun168567/cc-desk-tunnel:<版本>`，版本号相同就会拉到上游镜像。部署我的版本时一律设 `CC_DESK_TUNNEL_BUILD=1`（写在 `sudo env` 后面，写在 `sudo` 前面通常传不进去；或设 `CC_DESK_TUNNEL_IMAGE` 指向我的镜像仓库）。
3. 部署后检查 `/data/program/current`：若里面是上游装进去的更高版本，删掉该文件或对应目录，确保跑的是镜像里的 `/app`。
4. 给客户端提供我自己的安装包：`sudo cc-desk-tunnel client CC-Desk-Tunnel-Setup-X.Y.Z-x64.exe`（文件名必须是原名格式）。
5. 版本号：保持与所基于的上游版本一致，客户端与服务端同一版本。不要随意改大，否则与上游以后的正式版混淆。
6. 基线怎么选、协议版本怎么核对，见 `docs/custom/changes.md` 的「当前基线」。
