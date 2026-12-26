<div align="center">
  <img src="icon.svg" width="72" height="72" alt="dsh-llm-net-retry icon">

  # dsh-llm-net-retry

  **A retry safety net for dsh: transient network failures that gateways report in non-standard wordings are not recognized by the stock retry policy, so the whole turn hard-fails — this plugin picks them up and retries them.**

  [![npm version](https://img.shields.io/npm/v/@aiwayds/dsh-llm-net-retry.svg?label=npm)](https://www.npmjs.com/package/@aiwayds/dsh-llm-net-retry)
  [![requires dsh](https://img.shields.io/badge/dsh-%3E%3D0.3.0--rc.1-2A7BFF.svg)](https://github.com/deepseek-ai/deepseek-harness)

  [简体中文](README.md)
</div>

<div align="center">
  <h3>Found it useful? <a href="https://github.com/fan56/dsh-llm-net-retry/stargazers">Give it a Star on GitHub</a><br>Follow the author on <a href="https://xhslink.cn/o/Qf1iWPJZiM">Xiaohongshu</a></h3>
</div>

## Why

Some OpenAI-compatible gateways (e.g. [OpenCode Zen](https://opencode.ai/zen)) relay their own
upstream connection failure to the client — as the stream's terminal `finish_reason`, echoed
error payloads, etc. — instead of an HTTP/transport error. Those wordings sit outside the
stock retry policy's retryable classification, so nobody retries and the whole turn —
including subagent turns — fails outright, while an immediate retry almost always succeeds.

The plugin listens at the **end** of the `agent/request-error` waterfall: only when every
stock listener has declined AND the failure sits in the stock classifier's blind spot
(message AND code, double check) does it schedule its own bounded retry. If upstream ever
fixes the classification, or reclassifies a wording into a retryable code, this plugin
stands down automatically — no second retry budget is stacked behind the user's back.

A fix for the dsh base is prepared and well tested (fork branch
[`fix/network-error-retryable`](https://github.com/fan56/deepseek-harness/tree/fix/network-error-retryable);
dsh does not accept external PRs at the moment — reported through the official channel in
[Discussions #3949](https://github.com/deepseek-ai/deepseek-harness/discussions/3949)).
The same failure family keeps receiving new upstream reports since
([#3158](https://github.com/deepseek-ai/deepseek-harness/discussions/3158),
[#4361](https://github.com/deepseek-ai/deepseek-harness/discussions/4361)) with no fix
landed. Until it ships, this plugin is the remedy — and it stays harmless afterwards.

## Highlights

- **Works out of the box.** Default configuration just works; no settings namespace, no data files of its own.
- **Only acts in the blind spot.** The stock policy decides first; this net takes over only when every listener declined. A code guard keeps permanent failures (`AUTH` / `QUOTA` / `INVALID_REQUEST`…), caller aborts and stock-retryable codes out of the net entirely.
- **Stands down automatically.** Once upstream reclassifies a wording (e.g. as `TRANSPORT`), the stock policy takes over and no double retry is stacked behind the user's back.
- **Retries are visible and durable.** Each retry writes `llm/retry` / `llm/retry-started` session events, schema-compatible with the stock llm-retry, so TUI surfaces render them unchanged. Counting uses this plugin's own policy key (`net-retry:v1…`) and never touches the stock counters.
- **Covers the known blind-spot wordings.** `network_error`, `Provider finish_reason:`, `unsupported stop reason`, `unexpected EOF`, `remote error: tls: bad record MAC`, `stream_read_error`, `stream ended before/without …` — the full list with sources is in the [configuration and mechanics doc](docs/configuration.en.md).
- **Uninstall removes it cleanly.** No monkey-patching, no service replacement; dispose drops the listener and the patch layer goes with it.

## Install

This is a standalone dsh plugin, independent of any host UI: install it into **any dsh
profile** (replace `<profile>` with your profile name — profiles are created and managed
by the `dsh` CLI, not tied to the TUI):

```bash
dsh plugin --profile <profile> add @aiwayds/dsh-llm-net-retry
```

The `cordis.patch.yml` in this package mounts it under the plugin id
`dsh-llm-net-retry`; it takes effect for every dsh instance started from the profile it is
installed into (TUI, web, or a custom launcher).

> ⚠️ All `@deepseek-ai/*` packages are peerDependencies (resolved from the dsh closure) —
> never install them into the plugin as regular dependencies, or you get a second cordis
> closure and cryptic crashes.

## Uninstall

```bash
dsh plugin --profile <profile> remove @aiwayds/dsh-llm-net-retry
```

The host reconciles the profile automatically: the `dsh.profile.bundles` entry is spliced
out and the package's patch layer drops. The plugin keeps no data files and occupies no
settings namespace; `llm/retry` events already recorded in old session logs stay in the
session record (session data is host-managed).

## Turn it on or off

| Scenario | What to do |
|---|---|
| Default | Enabled on install, zero configuration needed |
| Temporarily off | Add `config: { mode: 'off' }` to the mount entry in the patch layer — removes the listener entirely, no activity |
| Tune the retries | Same `config:` block: `maxRetries` / `backoff`; defaults are 5 retries, 500 ms → 10 s exponential backoff, symmetric jitter 0.1 |

The full key table, validation rules, the complete matched-wording table with sources, the
code guard, the event schema and the backoff math are in the
[configuration and mechanics doc](docs/configuration.en.md).

## More details

- **Configuration and mechanics doc** (config keys / defaults / validation / matched-wording table / code guard / event schema / backoff math / verification / compatibility) — [English](docs/configuration.en.md) · [简体中文](docs/configuration.md)

<div align="center">
  <h3>Found it useful? <a href="https://github.com/fan56/dsh-llm-net-retry/stargazers">Give it a Star on GitHub</a><br>Follow the author on <a href="https://xhslink.cn/o/Qf1iWPJZiM">Xiaohongshu</a></h3>
</div>

---

Licensed under the [Apache 2.0-NC License](./LICENSE) (identifier: LicenseRef-Apache-2.0-NC; NC = No Claude, not Non-Commercial). Source-available, not OSI-approved open source. The license text comes from [try-works/apachenc](https://github.com/try-works/apachenc) with its optional automated-agent notice removed. Copyright 2026 fan56.
