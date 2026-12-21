### Found it useful? [Give it a Star on GitHub](https://github.com/fan56/dsh-llm-net-retry/stargazers) · Follow the author on [Xiaohongshu](https://xhslink.cn/o/Qf1iWPJZiM)

![Example feature preview](preview.svg)

A retry safety net for dsh: transient network failures that gateways report in non-standard wordings are not recognized by the stock retry policy, so the whole turn hard-fails — this plugin picks them up and retries them. Works out of the box with defaults.

## Highlights

- **Works out of the box.** No settings namespace, no data files of its own; enabled on install, zero configuration needed.
- **Only acts in the blind spot.** The stock policy decides first; this net takes over only when every listener declined. Permanent failures, caller aborts and stock-retryable codes never enter the net.
- **Stands down automatically.** Once upstream fixes the classification, the stock policy takes over and no double retry is stacked.
- **Retries are visible.** Each retry writes `llm/retry` / `llm/retry-started` session events, schema-compatible with the stock llm-retry, so TUI surfaces render them unchanged; counting uses this plugin's own policy key.
- **Uninstall removes it cleanly.** No monkey-patching, no service replacement — dispose drops the listener.

## What problem it solves

Some OpenAI-compatible gateways (e.g. [OpenCode Zen](https://opencode.ai/zen)) relay their own upstream connection failure to the client — as the stream's terminal `finish_reason`, echoed error payloads, etc. — instead of an HTTP/transport error. Those wordings sit outside the stock retry policy's retryable classification, so nobody retries and the whole turn (including subagent turns) fails outright — while an immediate retry almost always succeeds.

Real cases from upstream discussions: [#3158](https://github.com/deepseek-ai/deepseek-harness/discussions/3158) (`stream_read_error` classified as non-retryable `PI_AI_ERROR`), [#4361](https://github.com/deepseek-ai/deepseek-harness/discussions/4361) (gateway `finish_reason: "network_error"` defeats the stock retry).

## How it works

The plugin listens at the end of the `agent/request-error` waterfall:

1. `next()` is called first — the stock policy executors decide; if any of them retries, that decision passes through unchanged.
2. Only when every listener declined AND the failure sits in the classifier's blind spot (message AND code, double check) does the net schedule its own bounded retry (defaults: 5 retries, 500 ms → 10 s exponential backoff ±10% jitter).
3. Retries are durable `llm/retry` / `llm/retry-started` session events; counting uses this plugin's own policy key (`net-retry:v1…`) and never touches the stock counters.

Covered wordings: `network_error`, `Provider finish_reason:`, `unsupported stop reason`, `unexpected EOF`, `remote error: tls: bad record MAC`, `stream_read_error`, `stream ended before/without …`. The complete regex table, the code guard list and their sources are in [docs/configuration.en.md](https://github.com/fan56/dsh-llm-net-retry/blob/main/docs/configuration.en.md).

## Install

Install into any dsh profile (replace `<profile>` with your profile name):

```bash
dsh plugin --profile <profile> add @aiwayds/dsh-llm-net-retry
```

It takes effect for every dsh instance started from the profile it is installed into (TUI, web, or a custom launcher). Requires dsh >= 0.3.0-rc.1.

## Turn it off or tune it

All configuration rides the `config:` block of the mount entry in the patch layer — all optional, unknown keys are rejected:

| Key | Default | Description |
|---|---|---|
| `mode` | `"on"` | `"off"` removes the listener entirely, no activity |
| `maxRetries` | `5` | Maximum eligible retries after the first request |
| `backoff.initialDelayMs` | `500` | Initial backoff delay in ms |
| `backoff.maxDelayMs` | `10000` | Ceiling for a single delay in ms |
| `backoff.jitterRatio` | `0.1` | Symmetric jitter ratio, [0, 1] |

```bash
dsh plugin --profile <profile> remove @aiwayds/dsh-llm-net-retry
```

Uninstall removes the plugin and its patch layer; the plugin keeps no data files and occupies no settings namespace, and retry events already recorded stay in the session record.
