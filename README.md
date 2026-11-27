# dsh-account-freechat

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件：在输入框下方显示账户余额、今日消耗、本对话消耗，并在**任务完成时于右下角弹出提示小窗、播放提示音**。

> 2.0.0 起移除了「免费对话」网页版面板与按钮，只保留余额 / 消耗信息条和完成提示。包名保持不变，已安装的 profile 不受影响。

在 DSH 当前对话的输入框下方增加一行信息条：

```
余额 ¥12.34   |   今日 ¥0.56   |   本对话 ¥0.12          [充值] 🔔
```

- **余额**：来自 Harness 自己的 `deepseekAccount` 服务（充值余额 + 赠送余额），鼠标悬停可看分项。
- **今日**：今天 00:00 起，本机 DSH 所有会话按 DeepSeek 官方峰谷 token 价折算的消耗估算。
- **本对话**：当前这个会话从第一条消息到现在、按同一套单价折算的累计消耗估算。
- **充值**：打开 DeepSeek 开放平台充值页（`AccountView.links.topUpUrl`）。
- **🔔 / 🔕**：任务完成提示音开关。

任务跑完（一次 turn 结束）时，屏幕右下角浮出一张小卡片：

```
✓ 任务完成
  修一下 OCR 导出脚本的编码问题
  用时 2分13秒 · 12 步                        [查看] [✕]
```

同时播放一段两声的上行提示音。离开窗口去做别的事时，回来第一眼就能知道任务已经结束。

## 安装

需要 DeepSeek Harness Desktop（Electron 壳层；Web profile 会退回系统浏览器）。

```bash
dsh plugin --profile desktop add git+https://github.com/zzy-super/dsh-account-freechat.git
```

也可以在 DSH 的「设置 → 插件」里从 Git 地址或本地目录安装。安装后刷新页面或重启 DSH。

本插件没有 npm 依赖，只使用 Harness 的 `deepseekAccount` 服务。

## 金额是怎么来的

DSH 的账户服务只暴露**当前余额**，不暴露逐日账单。插件从会话日志的
`assistant/message.data.usage` 里累加真实 token 数，再按每条消息发生的时间
套用官方峰谷价：

| 单价（元 / 百万 token） | 高峰 | 空闲 |
| --- | --- | --- |
| 输入（缓存未命中） | 2 | 1 |
| 输入（缓存命中） | 0.04 | 0.02 |
| 输入（写入缓存） | 2 | 1 |
| 输出 | 8 | 4 |

- 高峰：北京时间周一至周五 9:00–12:00、14:00–18:00。
- 空闲：其余时段，包括周末；官方价是高峰的一半。
- 中国法定节假日没有内置日历，节假日会按工作日峰价估算——只会偏高，不会偏低。

默认值对应 `deepseek-flash`（DeepSeek-V4.1-Flash-1017）。如果账号走的是别的价目表，
在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 里覆盖：

```yaml
- id: account-freechat
  config:
    pricing:
      currency: CNY
      peak:
        inputPerMillion: 2
        cacheReadPerMillion: 0.04
        cacheWritePerMillion: 2
        outputPerMillion: 8
      idle:
        inputPerMillion: 1
        cacheReadPerMillion: 0.02
        cacheWritePerMillion: 1
        outputPerMillion: 4
```

也兼容旧的一组固定单价（`inputPerMillion` 等直接写在 `pricing` 下），此时高峰和空闲用同一组数字。

改完后保存文件即可通过 HMR 生效；如果 HMR 没跟上，重启 DSH。
金额用于看趋势，**不等于平台账单**。

## 任务完成提示

判据是会话日志里的 `turn/end` 事件，不是去猜界面状态：

- `turn/start` 记下开始时间，`step/start` 数步数，`turn/end` 的 `reason.kind` 决定语气：
  `completed` → 任务完成（✓）、`error` → 任务失败（!）、`blocked` → 需要你处理（?）、
  `aborted` → 已中断（·）、`max-tokens` → 达到输出上限（?）、`interrupted` → 会话被中断（?）。
  语气同时决定图标、颜色和音阶（完成上行、失败和需要处理下行、中性只有一个短音）。
- 默认只提示 **完成 / 失败 / 被阻塞** 三种。自己点「停止」的 `aborted` 不提示，
  免得按一次停止就弹一张卡片；想要就把它加进 `reasons`。
- 子代理会话（`header.origin === 'subagent'`）默认跳过，否则一次任务会连弹好几张。
- 标题取自 `sessionTitle` 投影，和侧栏里显示的是同一个字符串。
- 「用时」= `turn/end` 时间 − `turn/start` 时间；「步数」= 该 turn 的 `step/start` 个数。
  插件是在 turn 中途才加载的话没有开始时间，就只显示标题。

提示音是**实时合成**的两音音阶（完成：E5 → B5 上行；失败 / 需要处理：G4 → Eb4 下行），
不下载音频文件、不引入依赖、不联网。Electron 默认允许无手势播放；浏览器里
会在你第一次点击/按键时解锁音频上下文，解锁失败就只弹窗不发声。

卡片显示在 `shell.overlay` 上，最多同时堆 3 张，默认 8 秒后自动消失：

- **只有看得见、而且窗口有焦点的时候才计时。** 最小化、被遮挡、切到别的应用时到达的卡片
  不会在背后悄悄过期，切回来才开始计时——「离开一会儿回来知道结果」才是这个功能的意义。
  离开超过 2 分钟的卡片会在元信息前面带上完成时刻（如 `14:32`），不会被误当成刚刚完成。
- 鼠标移到按钮上、或键盘焦点落在卡片里时，倒计时暂停（进度条跟着停；恢复时重新计时）。
- 「查看」直接跳到那个对话（`uiWorkspace.openSession`）；服务缺失或抛错时会在卡片上说明，
  不会点了没反应。
- 卡片本身不接收点击（`pointer-events:none`，只有按钮可点），不会挡住下面的消息。
- 位置停在输入框卡片上方（`bottom: 168px`），不压发送按钮和 `[充值]`。
- 信息条上的 🔔 / 🔕 是提示音开关，状态存在浏览器 localStorage，不用改配置也不用重启。

### 配置

默认值就够用；要改就在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 里按 id 覆盖：

```yaml
- id: account-freechat
  config:
    notifications:
      enabled: true           # false = 完全不弹也不响
      toast: true             # 只要声音时设 false
      sound: true             # 只要小窗时设 false
      volume: 0.7             # 0–1（默认 0.7 已经比系统提示音略响）
      durationMs: 8000        # 小窗停留时间（2s–60s）
      reasons: [completed, error, blocked]   # 哪种 turn 结束要提示
      includeSubagent: false  # 子代理会话结束时是否也提示
```

改完保存即可通过 HMR 生效；没跟上就重启 DSH。`notifications` 是 Host 侧配置，
客户端会在下一次轮询里拿到新的 `settings`。

## 数据与状态

- `GET /dsh-account-freechat/state?sessionId=<id>`：余额、今日、当前会话。
- `GET /dsh-account-freechat/notify?since=<cursor>`：自 `since` 之后的完成提示。
  队列最多留 60 条、保留 5 分钟，客户端一次最多显示 3 张卡。
  `since=latest` 表示「从现在开始」，用于刚打开页面时不重播历史提示；响应里带 `cursor`
  和当前 `settings`，客户端下一次就用新的 `cursor` 取增量。
- 账户余额缓存 60 秒；今日账本在首次读取时扫描今天创建的会话，之后用 `session/event`
  增量累加。跨天自动归零。
- 完成提示只在内存里排队，不落盘、不发系统通知。
- 不写任何会话事件，也不改工作区状态。

## 位置

- 信息条：`conversation.composer.dock`（输入框卡片下方）。
- 完成提示：`shell.overlay` 上独立的 `account-freechat-toast`，只占右下角一小块。

## 卸载

在 DSH 设置 → 插件里停用/移除 `dsh-account-freechat`。

## 从 1.x 升级

1.x 里的「免费对话」网页版面板（`$DSH_HOME/freechat` 目录、`/freechat` 与
`/freechat-info` 路由、`chatUrl` / `freechatDir` 配置项）已在 2.0.0 移除。
如果你在 profile patch 里写过 `chatUrl` 或 `freechatDir`，它们现在会被忽略，可以删掉。
`$DSH_HOME/freechat` 目录不会被自动删除，可手动清理。

## License

MIT © 2026 zzy-super
