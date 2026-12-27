import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as NetRetry from '../lib/index.js'

const FAST = { maxRetries: 2, backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } }
const NETWORK_FAILURE = { message: 'Provider finish_reason: network_error', code: 'PI_AI_ERROR' }

// rc.1 removed sessions.create(); these tests only need append + snapshotEvents.
// A minimal in-memory double keeps assertions on the recorded event stream intact.
function makeSession() {
  const events = []
  return {
    append(type, data) { events.push({ type, data }) },
    snapshotEvents() { return events.slice() },
  }
}

async function setup(config = FAST) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PersistedSessionData)
  await ctx.plugin(SessionStore)
  // dsh 0.2.2-rc.1: AgentRegistry now declares `inject = ["sessionProjections"]`,
  // so the registry (and with it this plugin's own `inject = ["agents"]`)
  // never materializes unless the projection registry is installed first —
  // the real host mounts it at boot; the minimal context must mirror that.
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(NetRetry, config)
  const session = makeSession()
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/header', {
    header: { config: { provider: 'mock', model: 'mock' } },
    reason: 'initial',
  })
  const agent = { session }
  return { ctx, session, agent }
}

function dispatch(ctx, agent, failure, next) {
  return ctx.waterfall('agent/request-finish', {
    agent,
    turn: 1,
    step: 1,
    config: { provider: 'mock', model: 'mock' },
    reason: { kind: 'error', failure },
    retryPolicy: undefined,
    signal: new AbortController().signal,
  }, next ?? (() => Promise.resolve(undefined)))
}

const retryEvents = session =>
  session.snapshotEvents().filter(event => event.type === 'llm/retry')
const startedEvents = session =>
  session.snapshotEvents().filter(event => event.type === 'llm/retry-started')

test('retries a leaked network failure every downstream listener declined', async () => {
  const { ctx, session, agent } = await setup()
  try {
    const decision = await dispatch(ctx, agent, NETWORK_FAILURE)
    assert.deepEqual(decision, { kind: 'retry' })
    const events = retryEvents(session)
    assert.equal(events.length, 1)
    const data = events[0].data
    assert.equal(data.retry, 1)
    assert.equal(data.maxRetries, 2)
    assert.equal(data.provider, 'mock')
    assert.equal(data.turn, 1)
    assert.equal(data.step, 1)
    assert.equal(data.failure.message, 'Provider finish_reason: network_error')
    assert.ok(data.policyKey.includes('net-retry:v1'), data.policyKey)
    assert.ok(typeof data.retryId === 'string')
    assert.deepEqual(startedEvents(session).map(event => event.data.retry), [1])
    assert.equal(startedEvents(session)[0].data.retryId, data.retryId)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('passes an upstream retry decision through untouched', async () => {
  const { ctx, session, agent } = await setup()
  try {
    const upstream = { kind: 'retry' }
    const decision = await dispatch(ctx, agent, NETWORK_FAILURE, () => Promise.resolve(upstream))
    assert.equal(decision, upstream)
    assert.equal(retryEvents(session).length, 0)
    assert.equal(startedEvents(session).length, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('passes a declined non-network failure through', async () => {
  const { ctx, session, agent } = await setup()
  try {
    const decision = await dispatch(ctx, agent, { message: 'HTTP 400: invalid request', code: 'INVALID_REQUEST' })
    assert.equal(decision, undefined)
    assert.equal(retryEvents(session).length, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('counts retries per turn/step under its own policy key and stops at maxRetries', async () => {
  const { ctx, session, agent } = await setup()
  try {
    assert.deepEqual(await dispatch(ctx, agent, NETWORK_FAILURE), { kind: 'retry' })
    assert.deepEqual(await dispatch(ctx, agent, NETWORK_FAILURE), { kind: 'retry' })
    assert.equal(await dispatch(ctx, agent, NETWORK_FAILURE), undefined)

    const events = retryEvents(session)
    assert.deepEqual(events.map(event => event.data.retry), [1, 2])
    const ids = new Set(events.map(event => event.data.retryId))
    assert.equal(ids.size, 1, 'retry chain keeps one retryId')
    assert.deepEqual(startedEvents(session).map(event => event.data.retry), [1, 2])
  } finally {
    await ctx.fiber.dispose()
  }
})

test('an aborted turn signal prevents any durable retry record', async () => {
  const { ctx, session, agent } = await setup()
  try {
    const controller = new AbortController()
    controller.abort()
    const decision = await ctx.waterfall('agent/request-finish', {
      agent,
      turn: 1,
      step: 1,
      config: { provider: 'mock', model: 'mock' },
      reason: { kind: 'error', failure: NETWORK_FAILURE },
      retryPolicy: undefined,
      signal: controller.signal,
    }, () => Promise.resolve(undefined))
    assert.equal(decision, undefined)
    assert.equal(retryEvents(session).length, 0)
    assert.equal(startedEvents(session).length, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('mode off leaves the waterfall untouched', async () => {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PersistedSessionData)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(NetRetry, { mode: 'off' })
  const session = makeSession()
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/header', {
    header: { config: { provider: 'mock', model: 'mock' } },
    reason: 'initial',
  })
  try {
    const decision = await dispatch(ctx, { session }, NETWORK_FAILURE)
    assert.equal(decision, undefined)
    assert.equal(retryEvents(session).length, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('a downstream recovery error still reaches the net', async () => {
  const { ctx, session, agent } = await setup()
  try {
    const decision = await dispatch(ctx, agent, NETWORK_FAILURE, () => Promise.reject(new Error('listener exploded')))
    assert.deepEqual(decision, { kind: 'retry' })
    assert.equal(retryEvents(session).length, 1)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('retries the #4361/#3158 leak wordings the stock classifier misses', async () => {
  for (const failure of [
    { message: 'unexpected EOF', code: 'PI_AI_ERROR' },
    { message: 'remote error: tls: bad record MAC', code: 'PI_AI_ERROR' },
    { message: 'stream_read_error', code: 'PI_AI_ERROR' },
  ]) {
    const { ctx, session, agent } = await setup()
    try {
      const decision = await dispatch(ctx, agent, failure)
      assert.deepEqual(decision, { kind: 'retry' }, failure.message)
      const events = retryEvents(session)
      assert.equal(events.length, 1, failure.message)
      assert.equal(events[0].data.failure.message, failure.message)
      assert.equal(events[0].data.failure.code, failure.code)
    } finally {
      await ctx.fiber.dispose()
    }
  }
})

test('stands down when the code is one the stock policy owns, even on a match', async () => {
  const { ctx, session, agent } = await setup()
  try {
    // The future-proofing shape: upstream reclassifies the wording (or a user
    // narrows retryableCodes) so the stock policy owns the recovery.
    for (const failure of [
      { message: 'unexpected EOF', code: 'TRANSPORT' },
      { message: 'Provider finish_reason: network_error', code: 'TRANSPORT' },
      { message: 'unexpected EOF', code: 'INVALID_REQUEST' },
    ]) {
      const decision = await dispatch(ctx, agent, failure, () => Promise.resolve(undefined))
      assert.equal(decision, undefined, `${failure.message} (${failure.code})`)
    }
    assert.equal(retryEvents(session).length, 0)
    assert.equal(startedEvents(session).length, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})
