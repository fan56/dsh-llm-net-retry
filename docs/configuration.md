# 配置与机制参考

`dsh-llm-net-retry` 的技术参考：配置载体、全部配置键与默认值、校验规则、退避公式、重试事件
schema、覆盖的失败措辞全表与出处、code guard、验证方式与兼容性。事实以远端 `main` 分支源码
为准（核对日期 2026-12-22）。

## 配置载体

本插件**不占用 settings 命名空间**——配置走组合树 entry config，即在 patch 层（profile 的
`cordis.patch.yml`）的挂载条目里给 `config:` 段：

```yaml
- insert:
    - id: dsh-llm-net-retry
      name: '@aiwayds/dsh-llm-net-retry'
      config:
        mode: on            # 'off' 完全摘除 listener
        maxRetries: 5
        backoff:
          initialDelayMs: 500
          maxDelayMs: 10000
          jitterRatio: 0.1
```

全部可选，默认即用；省略 `config:` 段等于全默认。未知 key 直接报错（插件启动时校验并拒绝）。

## 配置键表

| 键 | 默认值 | 说明 |
|---|---|---|
| `mode` | `"on"` | `"off"` 完全摘除 listener：不安装、不监听、无任何活动（校验仍在启动时执行一次） |
| `maxRetries` | `5` | 首次请求之后最多重试次数；必须是非负安全整数 |
| `backoff.initialDelayMs` | `500` | 本地指数退避的初始延迟（毫秒）；必须为正有限数且 ≤ 2147483647（Node setTimeout 上限） |
| `backoff.maxDelayMs` | `10000` | 本地调度延迟的上限（毫秒）；约束同上，且必须 ≥ `initialDelayMs` |
| `backoff.jitterRatio` | `0.1` | 围绕每个延迟的对称随机抖动比例，范围 [0, 1] |

默认值对齐 llm-retry 原生策略（5 次重试、500 ms → 10 s 指数退避、对称抖动 0.1）。

校验规则（`src/index.ts` `resolveConfig`）：

- `config` 与 `config.backoff` 里的未知 key 抛错：`unknown key "..."`。
- `mode` 只接受 `"on"` / `"off"`。
- `maxRetries` 必须是非负安全整数（≥ 0）。
- `initialDelayMs` / `maxDelayMs` 必须为正有限数、≤ 2147483647，且 `initialDelayMs ≤ maxDelayMs`。
- `jitterRatio` 必须在 [0, 1]。

## 退避算法

每次重试的延迟（`localDelay`，`retry` 从 1 计）：

```
exponent   = min(retry - 1, 1024)
exponential = min(initialDelayMs * 2^exponent, maxDelayMs)
jitter     = 1 - jitterRatio + 2 * jitterRatio * random()   // random() ∈ [0, 1)
delay      = min(exponential * jitter, maxDelayMs)
```

默认参数下的延迟序列：500 / 1000 / 2000 / 4000 / 8000 ms（`maxRetries: 5`），每个延迟带
±10% 对称抖动，封顶 10000 ms。

重试计数持久在会话事件里：重试前从会话事件中查同一 `(turn, step, provider, policyKey)` 的
最近一条 `llm/retry`，取其 `retry` 作为上次进度；超过 `maxRetries` 即弃权。

## 重试事件与可见性

重试以会话事件落盘，schema 与 dsh-llm-retry 的同名事件 shape 兼容，TUI 无需改动即可展示。

`llm/retry`（每次等待前写入）：

| 字段 | 含义 |
|---|---|
| `retryId` | 该次请求-步骤重试链的稳定标识（整条链共用） |
| `turn` / `step` | 所在 turn 与请求步骤 |
| `provider` | provider 名 |
| `mode` | 恒为 `"normal"`（对齐原生 schema） |
| `policyKey` | 本插件自己的计数键（见下），与原生 llm-retry 分开 |
| `retry` / `maxRetries` | 第几次重试 / 上限 |
| `delayMs` | 本次等待毫秒数 |
| `failure` | 触发重试的 `LlmFailure` |

`llm/retry-started`（等待结束、下一次请求开始前写入）：`retryId` / `turn` / `step` / `retry`。

policyKey 是本插件配置的 JSON 序列化：

```
["net-retry:v1", maxRetries, initialDelayMs, maxDelayMs, jitterRatio]
```

绝不写入原生 llm-retry 的计数键。

## 覆盖的失败措辞（匹配面全表）

匹配条件是**消息 + 错误码双重判定**：消息命中下表任一正则（忽略大小写），且错误码不在
code guard 的「永不认领」名单里。正则出处：`src/match.ts`。

| 覆盖措辞（正则，忽略大小写） | 已知来源 |
|---|---|
| `network[-_ ]error` | 网关回传的 `finish_reason: "network_error"`（`_`/`-`/空格三种拼写都认）；DeepSeek 适配器把未知 finish reason 映射为 code `NETWORK_ERROR` |
| `provider finish_reason:` | pi-ai（`openai-completions`）对任何无法识别的网关 stop reason 的渲染 |
| `unsupported stop reason` | dsh 0.1.7 起 llm-deepseek Messages 线对未知 anthropic `stop_reason` 的报错（code `MALFORMED_RESPONSE`），是上一行的后继面 |
| `unexpected[ _-]?EOF` / `unexpected end of file` | 响应体被截断：Go `io.ErrUnexpectedEOF`、Node `HPE_UNEXPECTED_EOF…`（含后缀变体）、zlib 截断 gunzip |
| `\bbad record MAC\b` / `remote error: tls:` | 远端 fatal TLS alert（Go 渲染；实测案例见上游 #4361 评论） |
| `stream[_\s-]+read[_\s-]+error` | 网关归一化的流读取失败（`_`/空格/`-` 拼写都认；上游 #3158） |
| `stream ended before/without …` | 流在终止事件前干净收尾（code `STREAM_CLOSED`）：Messages 线 `DeepSeek Messages stream ended before message_stop`、pi-ai `pi-ai event stream ended without done/error` |

**刻意不匹配**（已是原生 `TRANSPORT`，原生策略接管）：undici 自身的截断措辞（`terminated`）、
openai SDK 的裸连接错误（`Connection error.`）。

## code guard：永不认领的码

错误码落在以下名单时，即使消息命中也让位（`src/match.ts` `NOT_OURS`）：

- **原生可重试集**（dsh-llm `DEFAULT_RETRYABLE_CODES`）：`EMPTY_RESPONSE` / `RATE_LIMIT` /
  `SERVER` / `TIMEOUT` / `TRANSPORT` —— 恢复权归原生策略，包括它「放弃重试」的决定。
- **永久失败**：`AUTH` / `INVALID_CREDENTIAL` / `INVALID_REQUEST` / `CONTEXT_WINDOW_EXCEEDED` /
  `QUOTA` / `ACCOUNT_QUOTA` —— 重试改变不了结果。
- **用户中止**：`ABORTED`。

其余码落到消息匹配：`PI_AI_ERROR` 兜底、DeepSeek 未知 reason 码（如 `NETWORK_ERROR`）、
裸抛 `UNKNOWN`、零星 `HTTP_<status>` 码，以及 Messages 线协议码 `MALFORMED_RESPONSE` /
`STREAM_CLOSED` / `UNSUPPORTED_CONTENT`。

这个守卫同时是「自动让位」机制：上游将来把某措辞归类为 `TRANSPORT` 等，原生策略自动接管，
本插件不再行动，不会叠加双重重试。

## 决策顺序与让位行为

插件挂在 `agent/request-error` waterfall 的末端：

1. **先调用 `next()`** —— provider 的策略执行器（`dsh-llm-retry`）先决策。任何一方决定重试，
   该决策原样透传，本插件不再介入。
2. 只有当所有 listener 都弃权（决策为空）、且失败通过「消息 + code」双重判定，才调度本插件
   的有界重试。
3. 下游 listener 抛异常时：记录 warn 日志后继续走本插件判定（不吞掉下游错误，也不因下游异常
   而放弃兜底）。
4. 等待期间收到中止信号（用户 abort 或插件 dispose）即取消等待，不发起重试。

`mode: 'off'` 时 `apply()` 直接返回：listener 完全不安装，启动后无任何活动（配置校验本身仍在
挂载时执行一次）。

## 卸载与 dispose

- 宿主卸载：profile `bundles` 条目被移除、patch 层随之消失；dispose 回调移除 listener、中止
  lifetime、等待所有进行中的恢复操作收尾。
- 插件自身无数据文件、不占 settings 命名空间；会话日志里已写入的 `llm/retry` /
  `llm/retry-started` 事件保留在会话记录中（会话数据由宿主管理，非插件落盘文件）。

## 验证

- 单测：匹配表（正/负例 × 各错误码、code guard、近失拼写）、注入随机数的退避计算、配置校验、
  真实 cordis context 上的决策链（透传/重试/计数/abort/mode off/下游异常韧性）。
- e2e：真实 agent loop + 真实 `llm-pi-ai` `openai-completions` adapter，打脚本化本地网关
  （前两次请求回 `finish_reason: "network_error"`；另一条 leg 回 relay-echo 形态的
  `finish_reason: "unexpected EOF"`）——重试后完成 turn、`llm/retry` 事件落盘；负向对照
  （无插件）一次请求后 turn 即硬失败。
- 集成核验：以本机安装的 dsh `0.1.7-rc.1` 分类器的真实输出为基准，逐措辞断言
  「官方归 `PI_AI_ERROR` ⇔ 本插件认领」。
- 真实宿主：smoke-boot 把构建产物装进隔离 scratch profile，真实 `dsh` CLI 组树、启动、卸载
  复原；另曾在 dsh 0.1.0-rc.8 的 `--profile tui` 上实测，重试链（指数退避、稳定 retryId、
  事件落盘、TUI 展示）全部正确。

```bash
npm test        # 先构建：npm run build（test 脚本本身不构建）
```

e2e 在隔离的临时 `$HOME` 下运行，绝不触碰 `~/.dsh`。

## 兼容性

- **dsh 下限**：`peerDependencies` 要求 `@deepseek-ai/dsh-agent` / `dsh-llm` / `dsh-session`
  `>=0.3.0-rc.1 <0.4.0`（`package.json` 口径）。只跟随 dsh RC/stable 线（CI 与发版在运行时解析
  latest/next 中更新的 dist-tag），不支持 alpha 线。
- Node engines：`^24.22.3 || >=26.13.1`。
- 面向 `agent/request-error` waterfall 与 `llm/retry` 事件 schema；`snapshotEvents` 软废弃照
  官方约定保留存量用法。插件对 dsh 本体零侵入：无 monkey-patch、不替换服务，dispose 即干净移除。

## 背景：分类盲区从哪来

### dsh `0.1.5-rc.2` 线（迁移前跟随的 rc/stable 线）

| 路径 | 产出的失败 | 原生分类 |
|---|---|---|
| `llm-pi-ai`（`openai-completions`） | `Provider finish_reason: network_error` | `PI_AI_ERROR`——不可重试 |
| `llm-deepseek` | `model stopped: network_error`，code `NETWORK_ERROR` | 不可重试 |
| `llm-pi-ai`（网关回传自身上游错误文本，[#4361](https://github.com/deepseek-ai/deepseek-harness/discussions/4361)） | `unexpected EOF` / `remote error: tls: bad record MAC` | `PI_AI_ERROR`——不可重试 |
| `llm-pi-ai`（[#3158](https://github.com/deepseek-ai/deepseek-harness/discussions/3158)） | `stream_read_error` | `PI_AI_ERROR`——不可重试 |

### dsh `0.1.7` 起：Messages 线（对照 tag `dsh-v0.1.7-rc.1` 的 `llm-deepseek` 源码核实）

官方 DeepSeek 适配器 Messages API-only（Chat Completions 与 `protocol` 选项删除，改走
anthropic 风格 `/messages` SSE），错误文案来源随之变化：

| 路径（0.1.7 Messages 线） | 产出的失败 | 原生分类 | 本插件 |
|---|---|---|---|
| 未知 `stop_reason`（`translate.ts` `stopReason()`） | `DeepSeek Messages stream: unsupported stop reason <reason>` | `MALFORMED_RESPONSE`——不可重试 | 认领（`network_error` 拼写由网络 pattern 覆盖，其余 reason 由 `unsupported stop reason` pattern 覆盖） |
| 流在 `message_stop` 前干净收尾（网关半关、代理 failover） | `DeepSeek Messages stream ended before message_stop`（pi-ai 线为 `pi-ai event stream ended without done/error`） | `STREAM_CLOSED`——不可重试 | 认领 |
| 读路径抛错（fetch 拒绝、body 读错误、TLS、undici 截断） | `DeepSeek Messages transport failed` | `TRANSPORT`——可重试 | 让位（原生策略接管） |
| SSE 带内 `error` 事件（`providerError`） | 网关回显文本 | 恒落在可重试集（`SERVER` 等） | 让位 |

即：旧的 EOF/TLS/stream-read 措辞在新线上多数落进 `TRANSPORT` 由原生策略接管（这正是 code
守卫的既有契约）；真正漏出分类盲区的是 `MALFORMED_RESPONSE` / `STREAM_CLOSED` 两个新面。

opencode 在上游修过同样的问题：
[40282c1](https://github.com/anomalyco/opencode/commit/40282c1d4d5476e6b536a72c0baf3a27bcf0e4df)、
[e0b9e68](https://github.com/anomalyco/opencode/commit/e0b9e68a68a8bc8367d84e305efd114d0445348a)。
