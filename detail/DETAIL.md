### 觉得有用？[去 GitHub 点个 Star](https://github.com/fan56/dsh-llm-net-retry/stargazers) · 关注作者[小红书主页](https://xhslink.cn/o/Qf1iWPJZiM)

![功能预览](preview.zh.svg)

dsh 的网络失败重试安全网：网关用非标准措辞上报的瞬时网络失败，原生重试策略不认、整个 turn 硬失败——本插件把它们接住重试。默认配置开箱即用。

## 亮点

- **装了即生效。** 不占 settings 命名空间，自身没有任何数据文件；安装即启用，无需配置。
- **只在盲区行动。** 先让原生策略决策，全部弃权才接管；永久失败、用户中止与原生可重试码永不进入本插件。
- **自动让位。** 上游修复分类后，原生策略自动接管，不会叠加双重重试。
- **重试可见。** 每次重试写 `llm/retry` / `llm/retry-started` 会话事件，schema 与原生 llm-retry 兼容，TUI 无需改动即可展示；计数用本插件自己的 policy key。
- **卸载即干净移除。** 无 monkey-patch、不替换服务，dispose 即移除。

## 它解决什么问题

一些 OpenAI 兼容网关（如 [OpenCode Zen](https://opencode.ai/zen)）把自身上游连接的瞬时失败回传给客户端——作为流的终止 `finish_reason`、错误负载回显等，而不是 HTTP/传输层错误。这些措辞不在 dsh 原生重试策略的可重试分类里，于是没人重试，整个 turn（包括 subagent turn）直接失败——而立即重试几乎总能成功。

上游讨论里的真实案例：[#3158](https://github.com/deepseek-ai/deepseek-harness/discussions/3158)（`stream_read_error` 归入不可重试的 `PI_AI_ERROR`）、[#4361](https://github.com/deepseek-ai/deepseek-harness/discussions/4361)（网关 `finish_reason: "network_error"` 打败原生重试）。

## 工作原理

插件挂在 `agent/request-error` waterfall 的末端：

1. 先调用 `next()`——原生策略执行器先决策，任何一方决定重试就原样透传。
2. 全部弃权且失败落在分类盲区（消息 + 错误码双重判定）时，才调度本插件自己的有界重试（默认 5 次，500 ms → 10 s 指数退避 ±10% 抖动）。
3. 重试以 `llm/retry` / `llm/retry-started` 会话事件落盘，计数用本插件自己的 policy key（`net-retry:v1…`），绝不污染原生计数。

覆盖的措辞：`network_error`、`Provider finish_reason:`、`unsupported stop reason`、`unexpected EOF`、`remote error: tls: bad record MAC`、`stream_read_error`、`stream ended before/without …`。完整正则表、code guard 名单与出处见 [docs/configuration.md](https://github.com/fan56/dsh-llm-net-retry/blob/main/docs/configuration.md)。

## 安装

装入任意 dsh profile（把 `<profile>` 换成你的 profile 名）：

```bash
dsh plugin --profile <profile> add @aiwayds/dsh-llm-net-retry
```

挂在哪个 profile，就对哪个 profile 启动的 dsh 实例生效（tui / web / 自定义 launcher 均可）。要求 dsh >= 0.3.0-rc.1。

## 关闭与调参

全部配置走 patch 层挂载条目的 `config:` 段，全部可选、未知 key 报错：

| 键 | 默认值 | 说明 |
|---|---|---|
| `mode` | `"on"` | `"off"` 完全摘除 listener，无任何活动 |
| `maxRetries` | `5` | 首次请求后最多重试次数 |
| `backoff.initialDelayMs` | `500` | 退避初始延迟（毫秒） |
| `backoff.maxDelayMs` | `10000` | 单次延迟上限（毫秒） |
| `backoff.jitterRatio` | `0.1` | 对称抖动比例，[0, 1] |

```bash
dsh plugin --profile <profile> remove @aiwayds/dsh-llm-net-retry
```

卸载移除插件与 patch 层；插件无数据文件、不占 settings 命名空间，会话日志里已写入的重试事件保留在会话记录中。
