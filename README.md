# dsh-account-freechat

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件：在输入框下方显示账户余额、今日消耗、本对话消耗，并在右侧提供「免费对话」网页版并排面板。

在 DSH 当前对话的输入框下方增加一行信息条：

```
余额 ¥12.34   |   今日 ¥0.56   |   本对话 ¥0.12          [充值] [免费对话]
```

- **余额**：来自 Harness 自己的 `deepseekAccount` 服务（充值余额 + 赠送余额），鼠标悬停可看分项。
- **今日**：今天 00:00 起，本机 DSH 所有会话按 DeepSeek 官方峰谷 token 价折算的消耗估算。
- **本对话**：当前这个会话从第一条消息到现在、按同一套单价折算的累计消耗估算。
- **充值**：打开 DeepSeek 开放平台充值页（`AccountView.links.topUpUrl`）。
- **免费对话**：准备 `$DSH_HOME/freechat` 目录（**不注册成侧栏工作区**）→ 在**当前对话**右侧打开网页版面板（不切换当前对话）。

## 安装

需要 DeepSeek Harness Desktop（Electron 壳层；Web profile 会退回系统浏览器）。

```bash
dsh plugin --profile desktop add git+https://github.com/zzy-super/dsh-account-freechat.git
```

也可以在 DSH 的「设置 → 插件」里从 Git 地址或本地目录安装。安装后刷新页面或重启 DSH。

本插件没有 npm 依赖，只使用 Harness 的 `deepseekAccount` 服务和 Electron `<webview>`。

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

## 免费对话（freechat）

`https://chat.deepseek.com/` 的响应头带 `content-security-policy: frame-ancestors 'none'`，
普通 iframe 无法嵌入。本插件分两条路径：

1. **Desktop**：在 `shell.overlay`（frame-wide 浮层）里用 Electron `<webview>` 显示网页版。
   浮层不属于任何会话，所以**切换对话时网页不会消失**；宽窗口下会收窄 `#root`、在右侧
   预留一列（并排），窄窗口下退回覆盖式浮层。关闭只是 `display:none`，webview 仍然挂载，
   下次打开立即恢复。
2. **Web**：检测不到 `dshDesktop` 时退回系统浏览器新窗口（`window.open`）。

浮层默认宽约 28vw（340–440px）。右上角有 `»` 收起、`↻` 刷新、`↗` 在系统浏览器打开、
`✕` 关闭。**展开时 DSH 主界面会动态收窄，给浮层预留一列；收起时对话自动补回空间**，
所以展开也不是盖在对话上，而是并排。点击浮层外的任何地方（对话、侧栏、输入框）会自动收成
右侧 36px 的「免费对话」竖条；点竖条重新展开。窗口宽度低于 1400px 时退回浮层模式，避免把
侧栏挤坏。关闭只是隐藏，webview 仍然活着。

### 避免「使用环境异常」

Electron 的默认 User-Agent 会带 `Electron/` 与 `DeepSeek Harness/` 标记，网页版会因此显示
「使用环境异常」。`<webview>` 只在 attach 前读取一次 `useragent` 属性，所以本插件在
`document.createElement('webview')` 返回时、任何插件把它挂到 DOM 之前，写入一个普通 Chrome UA。
效果是网页版正常显示登录页（手机号 / 验证码 / 微信扫码均可），不再出现安全提示。

这层 UA 替换对**所有** webview 生效，因为插件无法在创建时预知 webview 最终会导航到哪个地址。
它只去掉 Electron / DSH 的品牌标记，保留真实的 Chrome 版本，对普通网页浏览没有副作用；
插件停用时会恢复 `document.createElement`。

### 打开方式

- 「免费对话」：准备 `$DSH_HOME/freechat` 目录后，直接在**当前对话**右侧打开网页版并排面板；
  不会切换对话，也不会在侧栏注册 `freechat` 工作区。
- 网页版面板的 webview 分区键固定为 `cwd:$DSH_HOME/freechat`，登录状态沿用这个分区；
  侧栏里不会出现 `freechat` 工作区。

### 登录状态

第一次打开网页版时，需要在页面内登录一次（手机号、验证码或微信扫码）。
DSH Desktop 的 Browser 分区是**内存态**的（`dsh-sidebar-browser-<uuid>`，不是 `persist:`），
所以重启 DSH 后通常需要重新登录一次；这是 DSH Browser 分区机制的限制，不是本插件引入的。
同一次 DSH 运行期间切换会话、关闭/重新打开浮层都不会丢登录。

## 数据与状态

- `GET /dsh-account-freechat/state?sessionId=<id>`：余额、今日、当前会话。
- `GET /dsh-account-freechat/freechat-info`：返回 `$DSH_HOME/freechat` 路径（不依赖工作区）。
- `POST /dsh-account-freechat/freechat`：只创建 `$DSH_HOME/freechat` 目录，不注册工作区。
- 账户余额缓存 60 秒；今日账本在首次读取时扫描今天创建的会话，之后用 `session/event`
  增量累加。跨天自动归零。
- 不写任何会话事件，也不改工作区状态。

## 位置

- 信息条：`conversation.composer.dock`（输入框卡片下方）。
- 网页版：`shell.overlay` 的 frame-wide 浮层（Desktop）或系统浏览器（Web）。

## 卸载

在 DSH 设置 → 插件里停用/移除 `dsh-account-freechat`。`$DSH_HOME/freechat`
目录会保留，可手动删除。

## License

MIT © 2026 zzy-super
