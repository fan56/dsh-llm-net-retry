<div align="center">
  <img src="icon.svg" width="72" height="72" alt="dsh-llm-net-retry icon">

  # dsh-llm-net-retry

  **dsh 的网络失败重试安全网：网关用非标准措辞上报的瞬时网络失败，原生重试策略不认、整个 turn 硬失败——本插件把它们接住重试。**

  [![npm version](https://img.shields.io/npm/v/@aiwayds/dsh-llm-net-retry.svg?label=npm)](https://www.npmjs.com/package/@aiwayds/dsh-llm-net-retry)
  [![requires dsh](https://img.shields.io/badge/dsh-%3E%3D0.3.0--rc.1-2A7BFF.svg)](https://github.com/deepseek-ai/deepseek-harness)

  [English](README.en.md)
</div>

<div align="center">
  <h3>觉得有用？<a href="https://github.com/fan56/dsh-llm-net-retry/stargazers">去 GitHub 点个 Star</a><br>关注作者的<a href="https://xhslink.cn/o/Qf1iWPJZiM">小红书主页</a></h3>
</div>

## 为什么需要它

一些 OpenAI 兼容网关（如 [OpenCode Zen](https://opencode.ai/zen)）把自身上游连接的瞬时失败回传给客户端——作为流的终止 `finish_reason`、错误负载回显等，而不是 HTTP/传输层错误。这些措辞不在 dsh 原生重试策略的可重试分类里，于是没人重试，整个 turn（包括 subagent turn）直接失败——而这类故障立即重试几乎总能成功。

本插件挂在 `agent/request-error` waterfall 的**末端**兜底：只在所有原生 listener 都弃权、且失败落在官方分类盲区（消息 + 错误码双重判定）时，才调度自己的有界重试。上游哪天修复了分类，或把某措辞归入可重试码，本插件自动让位——不会在用户背后叠加第二份重试预算。

dsh 本体的修复已备好并充分测试（fork 分支
[`fix/network-error-retryable`](https://github.com/fan56/deepseek-harness/tree/fix/network-error-retryable)；
dsh 目前不接受外部 PR，已按官方渠道报告至
[Discussions #3949](https://github.com/deepseek-ai/deepseek-harness/discussions/3949)）。
此后同族问题仍在官方仓持续新增报告
（[#3158](https://github.com/deepseek-ai/deepseek-harness/discussions/3158)、
[#4361](https://github.com/deepseek-ai/deepseek-harness/discussions/4361)），修复尚未合入。
在此之前，本插件就是解决方案；合入后它也无害。

## 亮点

- **装了即生效。** 默认配置开箱即用；不占 settings 命名空间，自身没有任何数据文件。
- **只在盲区行动。** 先让原生策略决策，全部弃权才接管；错误码守卫保证永久失败（`AUTH` / `QUOTA` / `INVALID_REQUEST`…）、用户中止与原生可重试码永不进入本插件。
- **自动让位。** 上游将来把某措辞归类为 `TRANSPORT` 等可重试码后，原生策略自动接管，不会出现藏在用户背后的双重重试。
- **重试可见、可持久。** 每次重试写 `llm/retry` / `llm/retry-started` 会话事件，schema 与原生 llm-retry 兼容，TUI 无需改动即可展示；计数用本插件自己的 policy key（`net-retry:v1…`），绝不污染原生计数。
- **覆盖已知盲区措辞。** `network_error`、`Provider finish_reason:`、`unsupported stop reason`、`unexpected EOF`、`remote error: tls: bad record MAC`、`stream_read_error`、`stream ended before/without …`——完整清单与出处见[配置与机制文档](docs/configuration.md)。
- **卸载即干净移除。** 无 monkey-patch、不替换服务；dispose 即移除，patch 层随之消失。

## 安装

本插件是独立的 dsh 插件，与宿主 UI 无关：装入**任意 dsh profile** 即可（把 `<profile>` 换成你的
profile 名——profile 由 `dsh` CLI 自建自管，不是 tui 专属）：

```bash
dsh plugin --profile <profile> add @aiwayds/dsh-llm-net-retry
```

包内的 `cordis.patch.yml` 会以插件 id `dsh-llm-net-retry` 挂载，挂在哪个 profile，
就对哪个 profile 启动的 dsh 实例生效（tui / web / 自定义 launcher 均可）。

> ⚠️ 所有 `@deepseek-ai/*` 包都是 peerDependencies（由 dsh 闭包解析）——绝不要把它们当普通
> dependencies 装进插件，否则会出现第二份 cordis 闭包和诡异的崩溃。

## 卸载

```bash
dsh plugin --profile <profile> remove @aiwayds/dsh-llm-net-retry
```

宿主自动清掉 profile `bundles` 里对应的条目和插件的 patch 层。插件自身没有数据文件、不占
settings 命名空间；旧会话日志里已写入的 `llm/retry` 事件保留在会话记录中（会话数据由宿主管理）。

## 开启与关闭

| 场景 | 做法 |
|---|---|
| 默认 | 安装即启用，无需任何配置 |
| 临时关闭 | patch 层挂载条目加 `config: { mode: 'off' }`，完全摘除 listener，无任何活动 |
| 调整重试参数 | 同一 `config:` 段改 `maxRetries` / `backoff`；默认 5 次重试、500 ms → 10 s 指数退避、对称抖动 0.1 |

完整配置键表、校验规则、匹配措辞全表与出处、code guard、事件 schema、退避公式见
[配置与机制文档](docs/configuration.md)。

## 更多细节

- **配置与机制文档**（配置键 / 默认值 / 校验规则 / 匹配面全表 / code guard / 事件 schema / 退避公式 / 验证 / 兼容性）——[中文](docs/configuration.md) · [English](docs/configuration.en.md)

<div align="center">
  <h3>觉得有用？<a href="https://github.com/fan56/dsh-llm-net-retry/stargazers">去 GitHub 点个 Star</a><br>关注作者的<a href="https://xhslink.cn/o/Qf1iWPJZiM">小红书主页</a></h3>
</div>

---

本项目基于 [Apache 2.0-NC 许可证](./LICENSE) 发布（标识：LicenseRef-Apache-2.0-NC；NC 指 No Claude，不是 Non-Commercial）。该许可证为 source-available 许可，不是 OSI 认可的开源许可证。许可证文本取自 [try-works/apachenc](https://github.com/try-works/apachenc)，仅删去了其中可选的自动化代理提示段。Copyright 2026 fan56。
