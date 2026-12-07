import { createEnvelope, defineCommand, defineEvent, toEnvelopeMetadata } from '@kyuworks/schemas'
import type { Envelope, MessageDataShape } from '@kyuworks/schemas'
import { z } from 'zod'
import { describe, expect, it, vi } from 'vitest'
import { EnvelopeRejectedError } from '../errors.js'
import type { Context, CreateTaskWorkflowOpts, HatchetClient, JsonObject, TaskWorkflowDeclaration } from '../hatchet.js'
import { ConcurrencyLimitStrategy, KyuError, Priority, RateLimitDuration } from '../hatchet.js'
import type { EngineDuration } from './engineDuration.js'
import { decodeIncomingEnvelope, subscribe } from './subscribe.js'
import type { Subscription } from './subscribe.js'
import { ACCEPTED_ENGINE_DURATIONS, REFUSED_ENGINE_DURATIONS } from './__tests__/engineDurationCases.js'
import { toHatchetRateLimit } from './taskOptions.js'
import type { SharedTaskOptions, SubscriptionRateLimitOption } from './taskOptions.js'

const orderPlaced = defineEvent({
  name: 'shop.order.placed',
  version: 1,
  data: z.object({ orderId: z.uuid() }),
})

const orderPlacedV2 = defineEvent({
  name: 'shop.order.placed',
  version: 2,
  data: z.object({ orderId: z.uuid() }),
})

// A round trip through JSON matches what actually arrives at a Hatchet task's
// input: a plain object, not the typed Envelope value `createEnvelope` returns.
function asIncoming<T extends object>(value: T): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject
}

describe('decodeIncomingEnvelope', () => {
  it('accepts a valid envelope for the subscribed definition', async () => {
    const envelope = await createEnvelope(
      orderPlaced,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: 'a1f7f3e9-9f3a-4e3e-9f3a-2b1f7f3e9f3a', source: 'shop.api' },
    )

    const decoded = await decodeIncomingEnvelope(orderPlaced, asIncoming(envelope))

    expect(decoded).toEqual(envelope)
  })

  it('rejects a payload that is not an envelope', async () => {
    await expect(decodeIncomingEnvelope(orderPlaced, asIncoming({ not: 'an envelope' }))).rejects.toBeInstanceOf(
      EnvelopeRejectedError,
    )
  })

  it('rejects an envelope with the wrong name', async () => {
    const otherDefinition = defineEvent({
      name: 'shop.invoice.sent',
      version: 1,
      data: z.object({ orderId: z.uuid() }),
    })
    const envelope = await createEnvelope(
      otherDefinition,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )

    await expect(decodeIncomingEnvelope(orderPlaced, asIncoming(envelope))).rejects.toBeInstanceOf(
      EnvelopeRejectedError,
    )
  })

  it('rejects an envelope with the wrong version', async () => {
    const envelope = await createEnvelope(
      orderPlacedV2,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )

    await expect(decodeIncomingEnvelope(orderPlaced, asIncoming(envelope))).rejects.toBeInstanceOf(
      EnvelopeRejectedError,
    )
  })

  it('rejects a command envelope at an event subscription with the same name and version', async () => {
    const commandWithSameNameAndVersion = defineCommand({
      name: 'shop.order.placed',
      version: 1,
      data: z.object({ orderId: z.uuid() }),
    })
    const envelope = await createEnvelope(
      commandWithSameNameAndVersion,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )

    await expect(decodeIncomingEnvelope(orderPlaced, asIncoming(envelope))).rejects.toBeInstanceOf(
      EnvelopeRejectedError,
    )
  })

  it('rejects an event envelope at a command subscription with the same name and version', async () => {
    const eventWithSameNameAndVersion = defineEvent({
      name: 'shop.invoice.send',
      version: 1,
      data: z.object({ orderId: z.uuid() }),
    })
    const commandDefinition = defineCommand({
      name: 'shop.invoice.send',
      version: 1,
      data: z.object({ orderId: z.uuid() }),
    })
    const envelope = await createEnvelope(
      eventWithSameNameAndVersion,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )

    await expect(decodeIncomingEnvelope(commandDefinition, asIncoming(envelope))).rejects.toBeInstanceOf(
      EnvelopeRejectedError,
    )
  })

  it('rejects an envelope whose data fails the definition schema', async () => {
    // createEnvelope itself rejects invalid data at the publish boundary, so
    // build the bad payload by hand: this is what a hand-pushed or
    // schema-drifted event looks like on arrival.
    const valid = await createEnvelope(
      orderPlaced,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )
    const badPayload = { ...valid, data: { orderId: 'not-a-uuid' } }

    await expect(decodeIncomingEnvelope(orderPlaced, asIncoming(badPayload))).rejects.toBeInstanceOf(
      EnvelopeRejectedError,
    )
  })
})

describe('toHatchetRateLimit', () => {
  it('maps a per-tenant rate limit onto one dynamic engine rate limit', () => {
    expect(
      toHatchetRateLimit({ key: "'marketplace:' + additional_metadata.tenantId", limit: 50, period: 'minute' }),
    ).toEqual({
      dynamicKey: "'marketplace:' + additional_metadata.tenantId",
      units: 1,
      limit: 50,
      duration: RateLimitDuration.MINUTE,
    })
  })

  it('maps a constant key, which gives every run one shared bucket', () => {
    expect(toHatchetRateLimit({ key: "'marketplace'", limit: 2, period: 'second' })).toEqual({
      dynamicKey: "'marketplace'",
      units: 1,
      limit: 2,
      duration: RateLimitDuration.SECOND,
    })
  })

  it('refuses a limit below one, which the engine would read as a static-key lookup', () => {
    expect(() => toHatchetRateLimit({ key: "'marketplace'", limit: 0, period: 'minute' })).toThrow(KyuError)
  })

  it('refuses an empty key', () => {
    expect(() => toHatchetRateLimit({ key: '   ', limit: 1, period: 'minute' })).toThrow(KyuError)
  })
})

interface FakeHatchetClient {
  client: HatchetClient
  capturedOptions: () => CreateTaskWorkflowOpts | undefined
}

// The engine's HatchetClient carries private fields, so a stub cannot satisfy
// it structurally; a Pick of just `task` is comparable to the class type in
// one direction (the real class has a `task` method too), which is enough
// for a single, unchained `as` cast.
function fakeHatchetClient(namespace = ''): FakeHatchetClient {
  let captured: CreateTaskWorkflowOpts | undefined
  const stub: Pick<HatchetClient, 'config' | 'task'> = {
    task: (options: CreateTaskWorkflowOpts) => {
      captured = options
      return {} as TaskWorkflowDeclaration
    },
    config: { namespace } as HatchetClient['config'],
  }
  return { client: stub as HatchetClient, capturedOptions: () => captured }
}

describe('subscribe: option wiring', () => {
  it('carries rate limits, priority, executionTimeout, scheduleTimeout, backoff, retries and a concurrency array to the engine exactly', () => {
    const { client, capturedOptions } = fakeHatchetClient()

    subscribe(client, orderPlaced, {
      name: 'invoice-recorder',
      handler: () => undefined,
      concurrency: [
        { key: 'input.data.orderId', maxRuns: 1, strategy: 'fifo' },
        { key: "'global'", maxRuns: 2, strategy: 'cancel_newest' },
      ],
      retries: 4,
      backoff: { factor: 2, maxSeconds: 600 },
      rateLimits: [{ key: "'shop-api'", limit: 5, period: 'hour' }],
      executionTimeout: '30s',
      scheduleTimeout: '45s',
      priority: 'high',
    })

    const options = capturedOptions()
    expect(options?.concurrency).toEqual([
      { expression: 'input.data.orderId', maxRuns: 1, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
      { expression: "'global'", maxRuns: 2, limitStrategy: ConcurrencyLimitStrategy.CANCEL_NEWEST },
    ])
    expect(options?.retries).toBe(4)
    expect(options?.backoff).toEqual({ factor: 2, maxSeconds: 600 })
    expect(options?.rateLimits).toEqual([
      { dynamicKey: "'shop-api'", units: 1, limit: 5, duration: RateLimitDuration.HOUR },
    ])
    expect(options?.executionTimeout).toBe('30s')
    expect(options?.scheduleTimeout).toBe('45s')
    expect(options?.defaultPriority).toBe(Priority.HIGH)
  })

  // Pins the boundary of durable()'s 24h default: it lives in durable(), not
  // in applySharedTaskOptions, so subscribe() must never see it appear here.
  it('sets no executionTimeout when the caller gives none', () => {
    const { client, capturedOptions } = fakeHatchetClient()

    subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined })

    expect(capturedOptions()?.executionTimeout).toBeUndefined()
  })

  // The engine applies its own 5-minute schedule timeout when the field is
  // absent; neither helper may invent a default.
  it('sets no scheduleTimeout when the caller gives none', () => {
    const { client, capturedOptions } = fakeHatchetClient()

    subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined })

    expect(capturedOptions()?.scheduleTimeout).toBeUndefined()
  })

  // Each value was registered or refused by the local engine (v0.107.0) with the raw client; see taskOptions.ts.
  it.each([
    ['a fraction', '1.5s'],
    ['hours and minutes', '1h30m'],
    ['minutes and a fractional second', '1m30.5s'],
    ['milliseconds', '1000ms'],
    ['a repeated unit, which the engine adds up', '1s1s'],
    ['exactly the one second floor', '1s'],
  ] as const)('passes a scheduleTimeout of %s to the engine unchanged', (_shape, value) => {
    const { client, capturedOptions } = fakeHatchetClient()

    subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined, scheduleTimeout: value })

    expect(capturedOptions()?.scheduleTimeout).toBe(value)
  })

  // Under one second the engine registers the value and then fails every run at once without starting it (measured at
  // 0.5ms, 1ms and 10ms on a free slot); the SDK's smallest accepted value stays the one second it always was.
  it.each([
    ['zero', '0s'],
    ['under half a millisecond', '0.0000001s'],
    ['half a millisecond', '0.5ms'],
    ['one millisecond', '1ms'],
    ['just under the one second floor', '999ms'],
  ] as const)('refuses a scheduleTimeout of %s as under the one second floor', (_shape, value) => {
    const { client, capturedOptions } = fakeHatchetClient()

    expect(() =>
      subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined, scheduleTimeout: value }),
    ).toThrow(KyuError)
    expect(() =>
      subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined, scheduleTimeout: value }),
    ).toThrow(/under the one second minimum/)
    expect(capturedOptions()).toBeUndefined()
  })

  // The engine's convert_duration_to_interval (sql/schema/v1-core.sql at v0.107.0) raises on the long number parts and
  // on the totals past 9223372036 seconds; the workflow still registers and every event of its type is then lost.
  it.each([
    ['a negative duration', '-30s'],
    ['an exponent', '1e3s'],
    ['a number with no unit', '90' as EngineDuration],
    ['a fraction with no unit', '1.5' as EngineDuration],
    ['an unknown unit', '5x' as EngineDuration],
    ['an upper-case unit', '5M' as EngineDuration],
    ['leading spaces', '  5m'],
    ['more than the engine ceiling of about 292 years', '2562048h'],
    ['a total just past the 9223372036 second limit the engine stores', '2562047h47m16.5s'],
    ['a number of more than 15 characters', '1.0000000000000000s'],
    ['a number padded to more than 15 characters', '0000000000000001s'],
    ['an empty string', '' as EngineDuration],
  ] as const)('refuses a scheduleTimeout of %s before the engine', (_shape, value) => {
    const { client, capturedOptions } = fakeHatchetClient()

    expect(() =>
      subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined, scheduleTimeout: value }),
    ).toThrow(KyuError)
    expect(() =>
      subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined, scheduleTimeout: value }),
    ).toThrow(/not a duration the engine reads/)
    expect(capturedOptions()).toBeUndefined()
  })
})

describe('subscribe: executionTimeout', () => {
  it.each(ACCEPTED_ENGINE_DURATIONS)('passes an executionTimeout of %s to the engine unchanged', (_shape, value) => {
    const { client, capturedOptions } = fakeHatchetClient()

    subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined, executionTimeout: value })

    expect(capturedOptions()?.executionTimeout).toBe(value)
  })

  // No floor: under one second the engine still honours the timeout (a 50 ms body completed at '0s', a 3 s body failed).
  it.each([
    ['zero', '0s'],
    ['one millisecond', '1ms'],
    ['just under one second', '999ms'],
  ] as const)('passes an executionTimeout of %s to the engine unchanged', (_shape, value) => {
    const { client, capturedOptions } = fakeHatchetClient()

    subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined, executionTimeout: value })

    expect(capturedOptions()?.executionTimeout).toBe(value)
  })

  it.each(REFUSED_ENGINE_DURATIONS)('refuses an executionTimeout of %s before the engine', (_shape, value) => {
    const { client, capturedOptions } = fakeHatchetClient()
    const subscribeWith = (): Subscription =>
      subscribe(client, orderPlaced, { name: 'invoice-recorder', handler: () => undefined, executionTimeout: value })

    expect(subscribeWith).toThrow(KyuError)
    expect(subscribeWith).toThrow(`executionTimeout "${value}" is not a duration the engine reads`)
    expect(capturedOptions()).toBeUndefined()
  })
})

function engineRateLimits(options: SharedTaskOptions): CreateTaskWorkflowOpts['rateLimits'] {
  const { client, capturedOptions } = fakeHatchetClient('shop_')
  subscribe(client, orderPlaced, { ...options, name: 'invoice-recorder', handler: () => undefined })
  return capturedOptions()?.rateLimits
}

describe('subscribe: rateLimit in product units', () => {
  it('resolves per tenant to the same engine rate limit the explicit rateLimits form produces', () => {
    const sugar = engineRateLimits({ rateLimit: { per: 'tenant', limit: 100, window: 'hour' } })
    const explicit = engineRateLimits({
      rateLimits: [{ key: '"shop_invoice-recorder:" + input.tenantId', limit: 100, period: 'hour' }],
    })
    expect(sugar).toEqual([
      {
        dynamicKey: '"shop_invoice-recorder:" + input.tenantId',
        units: 1,
        limit: 100,
        duration: RateLimitDuration.HOUR,
      },
    ])
    expect(sugar).toEqual(explicit)
  })

  it('keys per correlation on the envelope correlation id', () => {
    expect(engineRateLimits({ rateLimit: { per: 'correlation', limit: 3, window: 'day' } })).toEqual([
      {
        dynamicKey: '"shop_invoice-recorder:" + input.correlationId',
        units: 1,
        limit: 3,
        duration: RateLimitDuration.DAY,
      },
    ])
  })

  it('keys per field on a payload path, counted by its text', () => {
    expect(
      engineRateLimits({ rateLimit: { per: 'field', field: 'data.orderId', limit: 500, window: 'minute' } }),
    ).toEqual([
      {
        dynamicKey: '"shop_invoice-recorder:" + string(input.data.orderId)',
        units: 1,
        limit: 500,
        duration: RateLimitDuration.MINUTE,
      },
    ])
  })

  it('refuses a subscription that sets both rateLimit and rateLimits', () => {
    expect(() =>
      engineRateLimits({
        rateLimit: { per: 'tenant', limit: 1, window: 'minute' },
        rateLimits: [{ key: "'shop-api'", limit: 1, period: 'minute' }],
      }),
    ).toThrow(/both rateLimit and rateLimits/)
  })

  it('refuses a limit that is not a whole number above zero, an unknown window and a field that is not a payload path', () => {
    const invalid: SubscriptionRateLimitOption[] = [
      { per: 'tenant', limit: 0, window: 'minute' },
      { per: 'tenant', limit: 1.5, window: 'minute' },
      JSON.parse('{"per":"tenant","limit":1,"window":"fortnight"}') as SubscriptionRateLimitOption,
      JSON.parse('{"per":"tenant","limit":1,"window":"hour","field":"data.orderId"}') as SubscriptionRateLimitOption,
      { per: 'field', field: 'data.orderId) || true', limit: 1, window: 'minute' },
      { per: 'field', field: 'input.data.orderId', limit: 1, window: 'minute' },
    ]
    for (const rateLimit of invalid) {
      expect(() => engineRateLimits({ rateLimit })).toThrow(KyuError)
    }
  })
})

describe('subscribe: name validation', () => {
  it.each([
    ['an uppercase letter', 'RecordOrder'],
    ['a space', 'record order'],
    ['a dot', 'shop.invoice.send'],
    ['an empty string', ''],
    ['a leading digit', '1record'],
    ['a leading dash', '-record'],
  ])('rejects %s before the engine is touched', (_shape, name) => {
    const { client, capturedOptions } = fakeHatchetClient()

    expect(() => subscribe(client, orderPlaced, { name, handler: () => undefined })).toThrow(KyuError)
    expect(() => subscribe(client, orderPlaced, { name, handler: () => undefined })).toThrow(/lowercase letters/)
    expect(capturedOptions()).toBeUndefined()
  })

  it('accepts a lowercase name with a dash and an underscore, unchanged', () => {
    const { client, capturedOptions } = fakeHatchetClient()

    const subscription = subscribe(client, orderPlaced, { name: 'record_order-2', handler: () => undefined })

    expect(capturedOptions()?.name).toBe('record_order-2')
    expect(subscription.name).toBe('record_order-2')
  })
})

// The engine's Context carries private fields, so a stub cannot satisfy it
// structurally; a Pick of just `additionalMetadata` is comparable to the
// class type in one direction, the same single, unchained `as` cast as
// `fakeHatchetClient` above.
function fakeHatchetContext(additionalMetadata: Record<string, string>): Context<JsonObject> {
  const noopLog = (): Promise<void> => Promise.resolve()
  // The rest is what buildHandlerContext reads once the trust edge passes.
  const stub: Pick<
    Context<JsonObject>,
    'additionalMetadata' | 'retryCount' | 'workflowRunId' | 'abortController' | 'logger'
  > = {
    additionalMetadata: () => additionalMetadata,
    retryCount: () => 0,
    workflowRunId: () => 'fake-run-id',
    abortController: new AbortController(),
    logger: { info: noopLog, debug: noopLog, warn: noopLog, error: noopLog, util: noopLog },
  }
  return stub as Context<JsonObject>
}

// Drives the captured workflow `fn` the way the engine would: input decoded
// from JSON, metadata read off a fake Context.
function subscribeCapturing() {
  const { client, capturedOptions } = fakeHatchetClient()
  const handler = vi.fn()
  subscribe(client, orderPlaced, { name: 'invoice-recorder', handler })
  const fn = capturedOptions()?.fn
  if (fn === undefined) throw new Error('subscribe did not capture a task fn')
  const deliver = (input: JsonObject, additionalMetadata: Record<string, string>): Promise<void> =>
    Promise.resolve(fn(input, fakeHatchetContext(additionalMetadata)))
  return { handler, deliver }
}

describe('subscribe: additionalMetadata checks', () => {
  it('rejects an empty additionalMetadata map', async () => {
    const { deliver, handler } = subscribeCapturing()
    const envelope = await createEnvelope(
      orderPlaced,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )

    await expect(deliver(asIncoming(envelope), {})).rejects.toBeInstanceOf(EnvelopeRejectedError)
    expect(handler).not.toHaveBeenCalled()
  })

  it('rejects when additionalMetadata envelopeId names a different envelope', async () => {
    const { deliver, handler } = subscribeCapturing()
    const envelope = await createEnvelope(
      orderPlaced,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )
    const other = await createEnvelope(
      orderPlaced,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )
    const metadata = { ...toEnvelopeMetadata(envelope), envelopeId: other.id }

    await expect(deliver(asIncoming(envelope), metadata)).rejects.toBeInstanceOf(EnvelopeRejectedError)
    expect(handler).not.toHaveBeenCalled()
  })

  it('rejects when additionalMetadata sets a tenantId the envelope does not have', async () => {
    const { deliver, handler } = subscribeCapturing()
    const envelope = await createEnvelope(
      orderPlaced,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: null, source: 'shop.api' },
    )
    const metadata = { ...toEnvelopeMetadata(envelope), tenantId: 'a1f7f3e9-9f3a-4e3e-9f3a-2b1f7f3e9f3a' }

    await expect(deliver(asIncoming(envelope), metadata)).rejects.toBeInstanceOf(EnvelopeRejectedError)
    expect(handler).not.toHaveBeenCalled()
  })

  it('rejects when additionalMetadata is missing the envelope tenantId', async () => {
    const { deliver, handler } = subscribeCapturing()
    const envelope = await createEnvelope(
      orderPlaced,
      { orderId: '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a' },
      { tenantId: 'a1f7f3e9-9f3a-4e3e-9f3a-2b1f7f3e9f3a', source: 'shop.api' },
    )
    const { tenantId: _tenantId, ...metadata } = toEnvelopeMetadata(envelope)

    await expect(deliver(asIncoming(envelope), metadata)).rejects.toBeInstanceOf(EnvelopeRejectedError)
    expect(handler).not.toHaveBeenCalled()
  })
})

const contactUpdated = defineEvent({
  name: 'crm.contact.updated',
  version: 1,
  data: z.object({ contactId: z.uuid() }),
})

const unitRenamed = defineEvent({
  name: 'crm.org_unit.renamed',
  version: 1,
  data: z.object({ orgUnitId: z.uuid(), name: z.string() }),
})

const CONTACT_ID = '2b1f7f3e-9f3a-4e3e-9f3a-2b1f7f3e9f3a'
const ORG_UNIT_ID = 'a1f7f3e9-9f3a-4e3e-9f3a-2b1f7f3e9f3a'

function subscribeListCapturing() {
  const { client, capturedOptions } = fakeHatchetClient()
  const seen: string[] = []
  const subscription = subscribe(client, [contactUpdated, unitRenamed], {
    name: 'keep-sort-keys',
    handler: (ctx) => {
      // Compiles only while the envelope narrows on its name.
      switch (ctx.envelope.name) {
        case 'crm.contact.updated':
          seen.push(`${ctx.envelope.name}:${ctx.envelope.data.contactId}`)
          break
        case 'crm.org_unit.renamed':
          seen.push(`${ctx.envelope.name}:${ctx.envelope.data.orgUnitId}:${ctx.envelope.data.name}`)
          break
      }
    },
  })
  const options = capturedOptions()
  const fn = options?.fn
  if (fn === undefined) throw new Error('subscribe did not capture a task fn')
  const deliver = async (envelope: Envelope<MessageDataShape>): Promise<void> => {
    await fn(asIncoming(envelope), fakeHatchetContext(toEnvelopeMetadata(envelope)))
  }
  return { subscription, options, seen, deliver, fn }
}

describe('subscribe: several message definitions', () => {
  it('registers one workflow triggered by every definition name', () => {
    const { options, subscription } = subscribeListCapturing()

    expect(options?.name).toBe('keep-sort-keys')
    expect(options?.onEvents).toEqual(['crm.contact.updated', 'crm.org_unit.renamed'])
    expect(subscription.messages).toEqual([
      { kind: 'event', name: 'crm.contact.updated' },
      { kind: 'event', name: 'crm.org_unit.renamed' },
    ])
  })

  it('decodes each envelope against the definition it names and hands the handler that one envelope', async () => {
    const { seen, deliver } = subscribeListCapturing()
    const contact = await createEnvelope(contactUpdated, { contactId: CONTACT_ID }, { tenantId: null, source: 'crm' })
    const unit = await createEnvelope(
      unitRenamed,
      { orgUnitId: ORG_UNIT_ID, name: 'North' },
      { tenantId: ORG_UNIT_ID, source: 'crm' },
    )

    await deliver(contact)
    await deliver(unit)

    expect(seen).toEqual([`crm.contact.updated:${CONTACT_ID}`, `crm.org_unit.renamed:${ORG_UNIT_ID}:North`])
  })

  it('rejects an envelope that matches none of the definitions, without calling the handler', async () => {
    const { seen, fn } = subscribeListCapturing()
    const envelope = await createEnvelope(orderPlaced, { orderId: CONTACT_ID }, { tenantId: null, source: 'shop.api' })

    await expect(
      Promise.resolve(fn(asIncoming(envelope), fakeHatchetContext(toEnvelopeMetadata(envelope)))),
    ).rejects.toThrow(
      /expected event crm\.contact\.updated v1 or event crm\.org_unit\.renamed v1, got event shop\.order\.placed v1/,
    )
    expect(seen).toEqual([])
  })

  it("validates data with the matching definition's schema, not another one in the list", async () => {
    const { seen, fn } = subscribeListCapturing()
    const contact = await createEnvelope(contactUpdated, { contactId: CONTACT_ID }, { tenantId: null, source: 'crm' })
    // Valid contact data under the org unit's name: only the org unit schema may judge it.
    const misnamed = { ...contact, name: 'crm.org_unit.renamed' }

    await expect(
      Promise.resolve(fn(asIncoming(misnamed), fakeHatchetContext(toEnvelopeMetadata(misnamed)))),
    ).rejects.toBeInstanceOf(EnvelopeRejectedError)
    expect(seen).toEqual([])
  })

  it('lists a name once when two versions of it share the subscription, and decodes each version', async () => {
    const { client, capturedOptions } = fakeHatchetClient()
    const versions: number[] = []
    subscribe(client, [orderPlaced, orderPlacedV2], {
      name: 'order-versions',
      handler: (ctx) => {
        versions.push(ctx.envelope.version)
      },
    })
    const fn = capturedOptions()?.fn
    if (fn === undefined) throw new Error('subscribe did not capture a task fn')
    const v1 = await createEnvelope(orderPlaced, { orderId: CONTACT_ID }, { tenantId: null, source: 'shop.api' })
    const v2 = await createEnvelope(orderPlacedV2, { orderId: CONTACT_ID }, { tenantId: null, source: 'shop.api' })

    await fn(asIncoming(v1), fakeHatchetContext(toEnvelopeMetadata(v1)))
    await fn(asIncoming(v2), fakeHatchetContext(toEnvelopeMetadata(v2)))

    expect(capturedOptions()?.onEvents).toEqual(['shop.order.placed'])
    expect(versions).toEqual([1, 2])
  })

  it('refuses an empty list and the same name and version twice, before the engine', () => {
    const { client, capturedOptions } = fakeHatchetClient()
    // A list built at run time can be empty whatever its type says.
    const noDefinitions: (typeof orderPlaced)[] = []

    expect(() =>
      subscribe(client, noDefinitions as [typeof orderPlaced], { name: 'empty', handler: () => undefined }),
    ).toThrow(/at least one message definition/)
    expect(() => subscribe(client, [orderPlaced, orderPlaced], { name: 'twice', handler: () => undefined })).toThrow(
      /shop\.order\.placed v1 twice/,
    )
    expect(capturedOptions()).toBeUndefined()
  })

  it('applies the shared task options to the one workflow as it does for one definition', () => {
    const { client, capturedOptions } = fakeHatchetClient()

    subscribe(client, [contactUpdated, unitRenamed], {
      name: 'keep-sort-keys',
      handler: () => undefined,
      // A key every message in the list carries; a `data` field only one definition has fails the others' runs.
      concurrency: { key: 'input.tenantId' },
      retries: 4,
      executionTimeout: '30s',
    })

    expect(capturedOptions()?.concurrency).toEqual({
      expression: 'input.tenantId',
      maxRuns: 1,
      limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN,
    })
    expect(capturedOptions()?.retries).toBe(4)
    expect(capturedOptions()?.executionTimeout).toBe('30s')
  })
})
