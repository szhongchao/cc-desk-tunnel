# 改动清单与移植

从 `CLAUDE.md` 拆出。增加、修改或撤回定制功能时更新，移植到上游新版本时逐项核对。

## 当前基线

上游正式版标签 `v0.3.33`（提交 `9d809f6`，协议 38）。以前基线上的同样改动留在本地分支 `custom/main-v0.3.32`（协议 38）、`custom/main-v0.3.30`（协议 36）作对照。

**基线选上游的正式版标签（`vX.Y.Z`），不选 main 上的任意提交。** 客户端与服务端能否连接，比的是 `packages/protocol/src/index.ts` 的 `PROTOCOL_VERSION`，不是版本号。上游 main 上未发布的提交可能已把协议加一而版本号没变，这样打出的客户端连官方同版本的服务端，会报“客户端与服务端（X.Y.Z）的版本不一致”。一定要用 main 上的提交时，服务端也必须用同一份代码本地构建。查服务端的协议：容器里 `/data/program/<版本>/packages/protocol/src/index.ts`，或镜像的 `/app/packages/protocol/src/index.ts`。

## 移植到上游新版本

```bash
git fetch origin --tags
git switch main && git merge --ff-only origin/main      # main 跟到上游最新（只作参考）
git branch custom/main-v<旧版本> custom/main            # 旧分支留作对照
git rebase --onto v<新版本> v<旧版本> custom/main       # 或逐个 cherry-pick [custom] 提交
```

冲突处优先采用上游的新写法，再把我的逻辑补进去。解决后按下面的清单逐项核对，跑完 `CLAUDE.md` 里的检查，再按 `docs/custom/packaging.md` 打包，并更新上面的基线。

## 发送前确认

会话没开 ccdt 终端时，发送前弹“将在桌面客户端中执行”（取消 / 确认 / 静默十分钟（确认））。

- 新增文件：`apps/desktop/src/CustomDesktopRunConfirm.tsx`
- 挂接点：`App.tsx` 的 `send()` 开头一处 `desktopRunConfirm.confirm()`，渲染处 `{desktopRunConfirm.dialog}`
- 静默对本窗口的所有会话生效，存 localStorage `ccdt.custom.desktopRunQuietUntil`
- 上游界面测试 `slash-commands.spec.ts`、`request-interruption.spec.ts` 顶部各加了一段 `[custom]` beforeEach，预先静默
- 测试：`apps/desktop/test/custom-send.spec.ts`

## 额度按钮显示重置时间

输入框旁的额度按钮在“5 小时 N%”后显示该窗口的重置时间，本地时间，格式 ` T15:20`，不加日期。按钮的悬停提示不变。

- 新增文件：`apps/desktop/src/CustomQuotaReset.ts`、`apps/desktop/test-main/custom-quota-reset.test.mjs`
- 挂接点：`ComposerControls.tsx` 一个 import，按钮文字的 `quota.map` 追加 `hourResetSuffix(...)`
- 上游界面测试 `live-status.spec.ts` 的期望文字改为正则（`[custom]` 注释）

## 定制功能的文案

- 新增文件：`packages/i18n/src/locales/{zh-CN,en}/custom.json`
- 挂接点：`packages/i18n/src/catalogs.ts` 登记 `custom` 命名空间（均有 `[custom]` 注释）；`resources.d.ts` 由 `node scripts/i18n-types.mjs` 生成

## GitHub 自动打包

- 新增文件：`.github/workflows/custom-package.yml`，没有改上游文件
- 步骤照上游 `package.yml`，移植时对照上游该文件有没有改动

## 撤回的功能

- 模型按钮显示默认模型和默认推理强度的具体值（已撤回，合并提交前的历史在本地分支 `backup/custom-main-before-squash`）：服务端运行 Claude Code 时，init 消息不带推理强度（2.1.354 实测），客户端拿不到，要做得改服务端。
