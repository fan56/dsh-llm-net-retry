# Configuration and mechanics reference

Technical reference for `dsh-llm-net-retry`: the config carrier, every config key with its
default, validation rules, the backoff math, the retry event schema, the complete
matched-wording table with sources, the code guard, verification and compatibility. Facts
match the remote `main` branch (verified 2026-12-22).

## Config carrier

The plugin uses **no settings namespace** — configuration rides the composition entry
config, i.e. the `config:` block of the mount entry in the patch layer (the profile's
`cordis.patch.yml`):

```yaml
- insert:
    - id: dsh-llm-net-retry
      name: '@aiwayds/dsh-llm-net-retry'
      config:
        mode: on            # 'off' removes the listener entirely
        maxRetries: 5
        backoff:
          initialDelayMs: 500
          maxDelayMs: 10000
          jitterRatio: 0.1
```

All options are optional — defaults work out of the box; omitting the `config:` block
selects all defaults. Unknown keys are rejected (validated and refused at startup).

## Config keys

| Key | Default | Description |
|---|---|---|
| `mode` | `"on"` | `"off"` removes the listener entirely: not installed, not listening, no activity (config validation still runs once at startup) |
| `maxRetries` | `5` | Maximum eligible retries after the first request; must be a non-negative safe integer |
| `backoff.initialDelayMs` | `500` | Initial local exponential-backoff delay in ms; must be a positive finite number ≤ 2147483647 (the Node setTimeout ceiling) |
| `backoff.maxDelayMs` | `10000` | Ceiling for locally scheduled delays in ms; same constraint, and must be ≥ `initialDelayMs` |
| `backoff.jitterRatio` | `0.1` | Symmetric random jitter ratio around each delay, range [0, 1] |

Defaults match llm-retry's stock policy (5 retries, 500 ms → 10 s exponential backoff,
symmetric jitter 0.1).

Validation rules (`resolveConfig` in `src/index.ts`):

- Unknown keys in `config` or `config.backoff` throw: `unknown key "..."`.
- `mode` accepts only `"on"` / `"off"`.
- `maxRetries` must be a non-negative safe integer (≥ 0).
- `initialDelayMs` / `maxDelayMs` must be positive finite numbers ≤ 2147483647, with
  `initialDelayMs ≤ maxDelayMs`.
- `jitterRatio` must be within [0, 1].

## Backoff math

The delay for each retry (`localDelay`, `retry` counted from 1):

```
exponent    = min(retry - 1, 1024)
exponential = min(initialDelayMs * 2^exponent, maxDelayMs)
jitter      = 1 - jitterRatio + 2 * jitterRatio * random()   // random() ∈ [0, 1)
delay       = min(exponential * jitter, maxDelayMs)
```

With the defaults the delay sequence is 500 / 1000 / 2000 / 4000 / 8000 ms
(`maxRetries: 5`), each jittered symmetrically ±10%, capped at 10000 ms.

Retry progress is durable in the session events: before scheduling, the plugin looks up
the most recent `llm/retry` for the same `(turn, step, provider, policyKey)` and takes its
`retry` as the previous progress; at or above `maxRetries` it declines.

## Retry events and visibility

Retries are durable session events, shape-compatible with dsh-llm-retry's same-named
events, so TUI surfaces render them unchanged.

`llm/retry` (written before each wait):

| Field | Meaning |
|---|---|
| `retryId` | Stable identity of this request-step retry chain (shared by the whole chain) |
| `turn` / `step` | The turn and request step |
| `provider` | Provider name |
| `mode` | Always `"normal"` (mirrors the stock schema) |
| `policyKey` | This plugin's own counting key (below), separate from stock llm-retry |
| `retry` / `maxRetries` | Which retry this is / the ceiling |
| `delayMs` | Milliseconds waited this round |
| `failure` | The `LlmFailure` that triggered the retry |

`llm/retry-started` (written after the wait, before the next request attempt):
`retryId` / `turn` / `step` / `retry`.

The policyKey is the JSON serialization of this plugin's config:

```
["net-retry:v1", maxRetries, initialDelayMs, maxDelayMs, jitterRatio]
```

It never writes into the stock llm-retry's counters.

## Matched failure wordings (complete table)

Matching is a **message AND code double check**: the message must hit one of the regexes
below (case-insensitive) AND the code must be outside the code guard's never-claim list.
Regexes from `src/match.ts`.

| Covered wording (regex, case-insensitive) | Known source |
|---|---|
| `network[-_ ]error` | Gateway-relayed `finish_reason: "network_error"` (`_`/`-`/space spellings all accepted); the DeepSeek adapter maps unknown finish reasons to code `NETWORK_ERROR` |
| `provider finish_reason:` | pi-ai's (`openai-completions`) rendering of any gateway stop reason it does not recognize |
| `unsupported stop reason` | Since dsh 0.1.7, llm-deepseek's Messages-wire error for an unknown anthropic `stop_reason` (code `MALFORMED_RESPONSE`) — the successor of the face above |
| `unexpected[ _-]?EOF` / `unexpected end of file` | A response body cut short: Go `io.ErrUnexpectedEOF`, Node's `HPE_UNEXPECTED_EOF…` (suffix variants included), zlib's truncated gunzip |
| `\bbad record MAC\b` / `remote error: tls:` | A fatal TLS alert from the remote side (Go rendering; live case in upstream #4361 comments) |
| `stream[_\s-]+read[_\s-]+error` | A gateway-normalized mid-stream read failure (`_`/space/`-` spellings; upstream #3158) |
| `stream ended before/without …` | A stream that ended cleanly before the terminal event (code `STREAM_CLOSED`): `DeepSeek Messages stream ended before message_stop` on the Messages wire, `pi-ai event stream ended without done/error` on pi-ai |

**Deliberately not matched** (already stock `TRANSPORT`; the stock policy owns them):
undici's own truncation wording (`terminated`) and the openai SDK's plain connection error
(`Connection error.`).

## Code guard: codes the net never claims

When the failure code is in one of these groups the net declines even on a message match
(`NOT_OURS` in `src/match.ts`):

- **The stock retryable set** (dsh-llm `DEFAULT_RETRYABLE_CODES`): `EMPTY_RESPONSE` /
  `RATE_LIMIT` / `SERVER` / `TIMEOUT` / `TRANSPORT` — recovery belongs to the stock
  policy, including its decision to stop retrying.
- **Permanent failures**: `AUTH` / `INVALID_CREDENTIAL` / `INVALID_REQUEST` /
  `CONTEXT_WINDOW_EXCEEDED` / `QUOTA` / `ACCOUNT_QUOTA` — no retry can change the outcome.
- **Caller aborts**: `ABORTED`.

Everything else falls through to the message patterns: the `PI_AI_ERROR` catch-all, the
DeepSeek unknown-reason codes (e.g. `NETWORK_ERROR`), raw-throw `UNKNOWN`, oddball
`HTTP_<status>` codes, and the Messages wire's protocol codes `MALFORMED_RESPONSE` /
`STREAM_CLOSED` / `UNSUPPORTED_CONTENT`.

The guard doubles as the stand-down mechanism: once upstream reclassifies a wording (e.g.
as `TRANSPORT`), the stock policy takes over automatically and this net stops acting — no
double retry is stacked.

## Decision order and stand-down behavior

The plugin listens at the end of the `agent/request-error` waterfall:

1. **`next()` is called first** — the provider's policy executors (`dsh-llm-retry`) decide.
   If any of them retries, that decision passes through unchanged and the net stays out.
2. Only when every listener declined (decision undefined) AND the failure passes the
   message + code double check does the net schedule its own bounded retry.
3. If a downstream listener threw: the net logs a warning and continues with its own check
   (the downstream error is not swallowed, and the net does not give up because of it).
4. An abort signal during the wait (user abort or plugin dispose) cancels the wait and no
   retry is issued.

With `mode: 'off'`, `apply()` returns immediately: the listener is never installed and
there is no activity after startup (config validation itself still runs once at mount).

## Uninstall and dispose

- Host uninstall: the profile `bundles` entry is spliced out and the patch layer drops;
  the dispose callback removes the listener, aborts the lifetime and waits for in-flight
  recovery operations to settle.
- The plugin keeps no data files and occupies no settings namespace; `llm/retry` /
  `llm/retry-started` events already recorded stay in the session record (session data is
  host-managed, not a plugin file).

## Verification

- Unit tests: matcher table (positive/negative × failure codes, the code guard, near-miss
  spellings), backoff math with an injected random, config validation, and the decision
  chain on a real cordis context (passthrough, retry, counting, abort, mode off,
  downstream-error resilience).
- End-to-end: the real agent loop + the real `llm-pi-ai` `openai-completions` adapter
  against a scripted local gateway (the first two requests answer
  `finish_reason: "network_error"`; another leg answers the relay-echo shape
  `finish_reason: "unexpected EOF"`) — the turn completes after the retries with
  `llm/retry` events recorded; the negative control (plugin absent) hard-fails after one
  request.
- Integration check: the real classifier output of the locally installed dsh `0.1.7-rc.1`
  is the baseline — every covered wording is asserted to be classified `PI_AI_ERROR`
  there and claimed by this net.
- Real host: smoke-boot installs the build into an isolated scratch profile and exercises
  real `dsh` CLI assembly, boot and uninstall restoration; additionally validated on a
  real dsh 0.1.0-rc.8 `--profile tui` host (backoff, stable retryId, durable events, TUI
  rendering all correct).

```bash
npm test        # build first: npm run build (the test script does not build)
```

The e2e suite runs in an isolated temp `$HOME` and never touches `~/.dsh`.

## Compatibility

- **dsh floor**: `peerDependencies` require `@deepseek-ai/dsh-agent` / `dsh-llm` /
  `dsh-session` `>=0.3.0-rc.1 <0.4.0` (per `package.json`). The plugin targets the dsh
  RC/stable line only (CI and releases resolve the newest of the `latest`/`next`
  dist-tags at runtime); the alpha line is not supported.
- Node engines: `^24.22.3 || >=26.13.1`.
- Targets the `agent/request-error` waterfall and the `llm/retry` event schema; the
  soft-deprecated `snapshotEvents` read remains per the official deprecation contract.
  The plugin is read-only with respect to the dsh base: no monkey-patching, no service
  replacement — dispose removes it cleanly.

## Background: where the blind spot comes from

### The dsh `0.1.5-rc.2` line (the rc/stable line tracked before the migration)

| Path | Failure produced | Stock classification |
|---|---|---|
| `llm-pi-ai` (`openai-completions`) | `Provider finish_reason: network_error` | `PI_AI_ERROR` — not retryable |
| `llm-deepseek` | `model stopped: network_error`, code `NETWORK_ERROR` | not retryable |
| `llm-pi-ai` (gateway-echoed upstream error text, [#4361](https://github.com/deepseek-ai/deepseek-harness/discussions/4361)) | `unexpected EOF` / `remote error: tls: bad record MAC` | `PI_AI_ERROR` — not retryable |
| `llm-pi-ai` ([#3158](https://github.com/deepseek-ai/deepseek-harness/discussions/3158)) | `stream_read_error` | `PI_AI_ERROR` — not retryable |

### Since dsh `0.1.7`: the Messages wire (verified against the `llm-deepseek` sources at tag `dsh-v0.1.7-rc.1`)

The official DeepSeek adapter is Messages API-only (Chat Completions and the `protocol`
option are gone; anthropic-style `/messages` SSE), which moves the error-text sources:

| Path (0.1.7 Messages wire) | Failure produced | Stock classification | This plugin |
|---|---|---|---|
| Unknown `stop_reason` (`translate.ts` `stopReason()`) | `DeepSeek Messages stream: unsupported stop reason <reason>` | `MALFORMED_RESPONSE` — not retryable | claimed (`network_error` spellings via the network pattern, every other reason via the `unsupported stop reason` pattern) |
| Stream ends cleanly before `message_stop` (gateway half-close, proxy failover) | `DeepSeek Messages stream ended before message_stop` (pi-ai wire: `pi-ai event stream ended without done/error`) | `STREAM_CLOSED` — not retryable | claimed |
| Read-path throws (fetch rejects, body read errors, TLS, undici truncation) | `DeepSeek Messages transport failed` | `TRANSPORT` — retryable | stands down (stock policy owns it) |
| In-band SSE `error` events (`providerError`) | gateway-echoed text | always lands in the retryable set (`SERVER` etc.) | stands down |

I.e. most of the old EOF/TLS/stream-read wordings now degrade to `TRANSPORT` and the stock
policy takes over — exactly the code guard's standing contract. The genuinely new
blind-spot faces are `MALFORMED_RESPONSE` / `STREAM_CLOSED`.

opencode fixed the same behavior upstream in
[40282c1](https://github.com/anomalyco/opencode/commit/40282c1d4d5476e6b536a72c0baf3a27bcf0e4df)
and
[e0b9e68](https://github.com/anomalyco/opencode/commit/e0b9e68a68a8bc8367d84e305efd114d0445348a).
