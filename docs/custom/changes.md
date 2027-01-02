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
- 测试：`apps/desktop/test/custom-send.spec.ts`（与延迟发送共用）

## 延迟发送

把输入框里的消息留到指定时间自动发送。

- 新增文件：`apps/desktop/src/CustomDelayedSend.tsx`
- 挂接点：
  - `App.tsx`：`useSchedules` 之后的 `useDelayedSends` / `scheduleDelayed` 一段（含 `gaveUpNotice`、`hourResetAt(quota)`）、`DelayedSendBar` 渲染、给 `<Composer>` 的 `tools` 属性。草稿在 `drafts.ts` 的 `DraftStore` 里，按钮自己订阅，`App.tsx` 用 `drafts.get()` 取
  - `Composer.tsx`：新增可选属性 `tools`，渲染在停止 / 发送按钮前
- 测试：`apps/desktop/test/custom-send.spec.ts`

菜单三项：

| 菜单项 | 按住 Shift 点 |
| --- | --- |
| 缓存失效前10分钟（HH:MM）发送（重复） | 弹窗改“缓存失效前多少分钟”，3 分钟起 |
| 缓存失效前10分钟（HH:MM）发送 | 同上 |
| 5小时额度重置后1分钟（HH:MM）发送 | 弹窗填“从现在起多少分钟后发送”，1～1440，默认填到额度重置后 1 分钟；不知道重置时间时直接点也弹此窗，默认 50 |

按缓存发送的两项：

- 缓存起点是会话最新一次模型请求的开始，即会话事件里最后一个“之后有模型回复”的 `tool.result` 或用户消息的时间。
- 缓存被刷新时，发送时间随之后延：一轮进行中每次请求都后延，另外每分钟重新计算一次。正在看的会话按事件精确后延，其他会话按“一轮结束时刻 + 缓存时长”估算。
- 手里的事件里没有缓存时长时（长的一轮占满了客户端拿到的那一页），按 1 小时算，不额外请求服务端。
- 缓存失效前 2 分钟仍未发出，则放弃并放回输入框。

- 前置条件：会话上下文不小于“设置 → 上下文与缓存 → 缓存过期前自动压缩”里的“上下文至少”（`minTokens`，服务端默认 100K；那里的自动压缩开关关着也按这个值）。不够时这两项不可选，并提示“当前会话上下文占比低于 X%（现为 Y%），暂不启动自动发送”，X = 该设置 ÷ 会话模型的窗口，不写死。上下文大小取最近一次 `native.metrics`，随待发消息保存；没有读数时不拦。额度重置项和自定义分钟数不受此限制。
- 设定之后上下文变小（例如压缩过）：立即暂停，单次和重复都一样。待发条显示“……缓存已经失效，不再发送；上下文回到 X% 以上后自动重新启动”，并通知一次（正在看这个会话时也进通知列表）；消息留在待发条里，不放回输入框，次数保留。上下文回到门槛以上且缓存未失效时自动继续；缓存已失效则等会话下一轮写入缓存。会话正在跑一轮时不判断，等这一轮结束；还没收到服务端的压缩设置时也不判断。没有打开的会话读不到新的上下文，要等打开它时才会暂停或恢复。

重复项：

- 发出后不移除，按“发出时刻 + 缓存时长”算下一次；发出后 1 分钟内不检测。
- 直到用户停止、发送被拒，或缓存失效前 2 分钟仍未发出才结束。会话正在跑一轮时不放弃，等这一轮结束后延。
- 待发条显示“本轮已发送 N 次”，从设定时起算，随待发消息保存，停止后清除。

额度重置项：

- 时间取账号额度里 `five_hour` 的 `resetsAt`。它和自定义分钟数都是固定时刻，不随缓存后延。
- 到点时会话忙或未连接，最多再等 10 分钟（同定时任务），之后放回输入框。

共同规则：

- 只在窗口开着且已连接时发送；待发消息存 localStorage `ccdt.custom.delayedSends`。
- 会话忙、未连接时重试；服务端拒绝发送时不重试，立即放回输入框并通知（同定时任务）。

## 额度按钮显示重置时间

输入框旁的额度按钮在“5 小时 N%”后显示该窗口的重置时间，本地时间，格式 ` T15:20`，不加日期。按钮的悬停提示不变。

- 新增文件：`apps/desktop/src/CustomQuotaReset.ts`、`apps/desktop/test-main/custom-quota-reset.test.mjs`
- 挂接点：`ComposerControls.tsx` 一个 import，按钮文字的 `quota.map` 追加 `hourResetSuffix(...)`
- 上游界面测试 `live-status.spec.ts` 的期望文字改为正则（`[custom]` 注释）

## 连接服务端的代理设置

“设置 → 连接 → 连接代理”里填 HTTP 或 SOCKS5 代理（地址、端口、可选的用户名和密码），本机到服务端主机的所有连接都经过它：控制连接、执行通道、文件面板、安装包下载、服务端升级。登录窗口的“本机设置”里也能填。只改了客户端。

- 新增文件：`apps/desktop/electron/custom-proxy.cjs`（存取、HTTP CONNECT / SOCKS5、IPC）、`apps/desktop/src/CustomProxySettings.tsx`
- 挂接点：
  - `electron/proxy-bridge.mjs`：`connectService` 里 `resolveProxy` 给出 `custom` 对象时改用 `openCustomProxy`；“Reached …”日志
  - `electron/main.cjs`：三处 `resolveProxy` 改为 `serviceProxy`，注册 IPC。上游新增到服务端的连接时，也要用它
  - `electron/connect-errors.mjs`：`controlFailure` 直接采用 `custom:` 开头的说明，`via` 区分系统代理和设置里的代理
  - `electron/preload.cjs`、`src/desktop.d.ts`：`customProxy`；`src/SettingsPage.tsx`：连接页渲染一处
  - `apps/cli/src/connection.mjs`、`main.mjs`：ccdt 用同一设置，先于 `https_proxy` 等环境变量
- 开启后不跟随系统代理，代理不可用或设置文件读不出来时连接失败，不改为直连；服务地址是本机回环时不走代理。关闭时行为同上游
- 存在桌面客户端目录的 `custom-proxy.json`，本机所有连接共用。密码是明文（ccdt 读不了 safeStorage 加密的内容），不传给渲染页
- 保存后新连接生效；“立即重连”按连接中断处理，服务端保留正在运行的会话，但本机正在执行的命令会中断
- 不经过它的：GitHub 上的更新检查、更新说明和安装包（仍跟随系统代理）、内置浏览器、在系统浏览器里打开的网页
- 测试：`apps/desktop/test-main/custom-proxy.test.mjs`、`apps/desktop/test/custom-proxy.spec.ts`

## 新会话默认 Opus 5.6、中等推理强度

在客户端里新建会话（含普通会话、别的电脑上的项目、定时任务新建的会话）后，紧接着发一次 `session.configure`。没设上时会话照常可用，只提示。

- 新增文件：`apps/desktop/src/CustomNewSession.ts`，模型和强度是其中的两个常量
- 挂接点：`App.tsx` 的 `setUpFailed` 和四处 `setUpNewSession()`（`createSession`、`createElsewhere`、`newSession` 的浏览器分支、定时任务）
- 模型优先用账号模型列表里 `resolvedModel` 为 `claude-opus-5-6` 的那一项（现为 `opus`），没有列表时用完整 ID；不用 `default` 项，否则模型按钮显示成“Default”
- 定时任务自己指定的模型和强度优先；ccdt 新建的会话、分叉的会话不受影响
- 测试：`apps/desktop/test-main/custom-new-session.test.mjs`、`apps/desktop/test/custom-new-session.spec.ts`

## 输入框的粘贴按钮

输入框没有文字时，右上角显示“粘贴”按钮，点一下把剪贴板里的内容放入输入框（不发送）；有文字后按钮消失。

- 新增文件：`apps/desktop/src/CustomPaste.tsx`、`CustomPaste.css`
- 挂接点：`Composer.tsx` 一个 import、`composer-toolbar` 前渲染一处；`electron/main.cjs` 的 `custom:paste`，`preload.cjs`、`desktop.d.ts` 的 `pasteClipboard`
- 桌面客户端由主进程对当前焦点执行粘贴，效果同 Ctrl+V（剪贴板里是截图或文件时，也作为附件放入），页面不读取剪贴板
- 浏览器入口用 `navigator.clipboard.readText()`，只取文本，浏览器可能先询问权限；非 HTTPS 页面没有这个接口，不显示按钮
- 测试：`apps/desktop/test/custom-paste.spec.ts`

## 远程 ccdt 打开

在一台电脑上，让会话所在的那台电脑弹出 ccdt 终端并打开这个会话。只改了客户端，两台电脑都要装带此功能的客户端，会话所在电脑的客户端要开着并连着同一个服务端（只跑 `ccdt online` 的不行）。

- 入口：输入框上方的“SDK”标识点开后有“用 ccdt 打开”“远程 ccdt 打开”两项；终端开着时点“CLI”标识，“接着聊”下面也有“远程 ccdt 打开”，服务端把同一个终端转到会话所在的电脑，原来的窗口让出，正在做的不中断；会话菜单里也有“远程 ccdt 打开”，本机的会话同样列出但置灰。会话就在本机、在服务端或那台电脑离线时不可选，并说明原因
- 新增文件：`apps/desktop/electron/custom-remote-ccdt.cjs`、`apps/desktop/src/CustomRemoteCcdt.tsx`
- 挂接点：
  - `electron/main.cjs`：`registerRemoteCcdt`（用文件面板的 `panel()`）；`preload.cjs`、`desktop.d.ts` 的 `remoteCcdt`
  - `App.tsx`：`useRemoteCcdt`，会话菜单一项，`<Composer>` 的 `terminalControl` 在没有终端时给出 `SdkChip`（`Composer.tsx` 没改，浏览器入口仍是它自带的“SDK”标识）
  - `TerminalControl.tsx`：可选属性 `more`，追加到“CLI”菜单
- 做法：经文件面板的 SFTP 在对方用户目录的 `.cc-desk-tunnel-custom/remote-ccdt` 里写请求文件，只含会话 ID，不含凭据；对方客户端每秒看一次该目录，由连着这个会话所在服务端的那个以独占创建 `.taken` 文件的方式领取（Windows 上两个进程同时改名可能都成功），用自己的登录信息走原有的 `ccdt:open`，再写回结果
- 10 秒没有客户端领取就撤回请求并提示；没能撤回的请求，对方 30 秒后不再打开；领取后最多等到 150 秒
- 手机（微信小程序，另一个仓库）也能请电脑打开：浏览器入口没有文件通道，所以借服务端会原样转给那台电脑的 `bg.log`，名字为 `ccdt-<去掉横线的会话 ID>`，`tail` 1 是打开、2 是接着等，“日志”内容是结果的 JSON。服务端和协议没改；没更新的客户端会答“没有这个后台服务”，小程序据此提示更新
  - 新增文件：`apps/desktop/electron/custom-phone-ccdt.cjs`，由 `custom-remote-ccdt.cjs` 创建，领取和回报与电脑之间的请求共用
  - 挂接点：`electron/main.cjs` 的 `ensureBgManager` 里一行 `phoneCcdt.attach(bgManager)`，替换该实例的 `handleRequest`
  - 依赖上游的：`web-commands.ts` 允许浏览器发 `bg.log`；`server.ts` 转发前不检查名字是否存在；`BgServiceManager.handleRequest` 的参数和返回值
  - 测试：`apps/desktop/test-main/custom-phone-ccdt.test.mjs`
- 依赖上游的：`files.mjs` 的 `home / mkdir / list / read / rename / remove / transfer`，`ccdt.mjs` 的 `openSession` 返回值
- 测试：`apps/desktop/test-main/custom-remote-ccdt.test.mjs`、`apps/desktop/test/custom-remote-ccdt.spec.ts`

## 定制功能的文案

- 新增文件：`packages/i18n/src/locales/{zh-CN,en}/custom.json`
- 挂接点：`packages/i18n/src/catalogs.ts` 登记 `custom` 命名空间（均有 `[custom]` 注释）；`resources.d.ts` 由 `node scripts/i18n-types.mjs` 生成

## GitHub 自动打包

- 新增文件：`.github/workflows/custom-package.yml`，没有改上游文件
- 步骤照上游 `package.yml`，移植时对照上游该文件有没有改动

## 撤回的功能

- 模型按钮显示默认模型和默认推理强度的具体值（已撤回，合并提交前的历史在本地分支 `backup/custom-main-before-squash`）：服务端运行 Claude Code 时，init 消息不带推理强度（2.1.354 实测），客户端拿不到，要做得改服务端。
