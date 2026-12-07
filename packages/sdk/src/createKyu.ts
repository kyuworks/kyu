import type { MessageData, MessageDataShape, MessageDefinition, MessageSchema } from '@kyuworks/schemas'
import { cancelRunsFor } from './consume/cancelRuns.js'
import { durableForDefinitions } from './consume/durable.js'
import type { DurableListOptions, DurableOptions } from './consume/durable.js'
import {
  cancelUnsettledRunsForTenant,
  cancelUnsettledRunsInNamespace,
  readUnsettledRunsForTenant,
  readUnsettledRunsInNamespace,
} from './consume/namespaceRuns.js'
import { readRunOutcomes } from './consume/runOutcomes.js'
import type { KyuRuns } from './consume/runOutcomes.js'
import { readRunProgressForCorrelation } from './consume/runProgress.js'
import { subscribeToDefinitions } from './consume/subscribe.js'
import type {
  MessageDefinitionList,
  SubscribeListOptions,
  SubscribeOptions,
  Subscription,
} from './consume/subscribe.js'
import { createWorker } from './consume/worker.js'
import type { CreateWorkerOptions, KyuWorker } from './consume/worker.js'
import type { HatchetClient } from './hatchet.js'
import { onceById } from './outbox/onceById.js'
import { createPublisher } from './outbox/publish.js'
import type { Publisher } from './outbox/publish.js'
import type { KyuTenants } from './outbox/tenantPause.js'
import { startRelay } from './relay/index.js'
import type { Relay, RelayOptions } from './relay/index.js'
import { createScheduleRunner } from './schedule/scheduleRunner.js'
import type { ScheduleRunnerOptions } from './schedule/scheduleRunner.js'
import { createSchedules } from './schedule/schedules.js'
import type { KyuSchedules } from './schedule/schedules.js'

export interface CreateKyuOptions {
  hatchet: HatchetClient
  source: string
}

// `Omit<RelayOptions, 'hatchet'>` alone only rejects an object literal that
// names `hatchet`; a value already typed `RelayOptions` has the field and
// still satisfies the Omit structurally. `hatchet?: never` closes that gap.
export type KyuRelayOptions = Omit<RelayOptions, 'hatchet'> & { hatchet?: never }

// One bound entry point over the standalone outbox/relay/consume functions;
// no new behaviour lives here.
export interface Kyu {
  publish: Publisher['publish']
  onceById: typeof onceById
  subscribe<S extends MessageSchema>(
    definition: MessageDefinition<S>,
    options: SubscribeOptions<MessageData<MessageDefinition<S>>>,
  ): Subscription
  subscribe<const D extends MessageDefinitionList>(definitions: D, options: SubscribeListOptions<D>): Subscription
  durable<S extends MessageSchema>(
    definition: MessageDefinition<S>,
    options: DurableOptions<MessageData<MessageDefinition<S>>>,
  ): Subscription
  durable<const D extends MessageDefinitionList>(definitions: D, options: DurableListOptions<D>): Subscription
  runs: KyuRuns
  /** Holds one business tenant's new messages in the outbox until resumed; see README "Tenant pause". */
  tenants: KyuTenants
  worker(name: string, options: CreateWorkerOptions): Promise<KyuWorker>
  startRelay(options: KyuRelayOptions): Relay
  schedules: KyuSchedules
  /** Registers the one task every `schedules.create` cron fires. Pass the result to `worker`'s `subscriptions` like any other. */
  scheduleRunner(options: ScheduleRunnerOptions): Subscription
}

export function createKyu(options: CreateKyuOptions): Kyu {
  const { hatchet, source } = options
  const publisher = createPublisher({ source })

  return {
    publish: (tx, definition, data, publishOptions) => publisher.publish(tx, definition, data, publishOptions),
    onceById,
    subscribe: (
      target: MessageDefinition | MessageDefinitionList,
      subscribeOptions: SubscribeOptions<MessageDataShape>,
    ) => subscribeToDefinitions(hatchet, target, subscribeOptions),
    durable: (target: MessageDefinition | MessageDefinitionList, durableOptions: DurableOptions<MessageDataShape>) =>
      durableForDefinitions(hatchet, target, durableOptions),
    runs: {
      forEnvelope: (envelopeId, runOptions) => readRunOutcomes(hatchet, envelopeId, runOptions),
      forCorrelation: (correlationId, runOptions) => readRunProgressForCorrelation(hatchet, correlationId, runOptions),
      cancelForEnvelope: (envelopeId, runOptions) =>
        cancelRunsFor(hatchet, { key: 'envelopeId', id: envelopeId, caller: 'runs.cancelForEnvelope' }, runOptions),
      cancelForCorrelation: (correlationId, runOptions) =>
        cancelRunsFor(
          hatchet,
          { key: 'correlationId', id: correlationId, caller: 'runs.cancelForCorrelation' },
          runOptions,
        ),
      unsettledInNamespace: (namespaceOptions) => readUnsettledRunsInNamespace(hatchet, namespaceOptions),
      cancelUnsettledInNamespace: (namespaceOptions) => cancelUnsettledRunsInNamespace(hatchet, namespaceOptions),
      unsettledForTenant: (tenantId, tenantOptions) => readUnsettledRunsForTenant(hatchet, tenantId, tenantOptions),
      cancelForTenant: (tenantId, tenantOptions) => cancelUnsettledRunsForTenant(hatchet, tenantId, tenantOptions),
    },
    tenants: publisher.tenants,
    worker: (name, workerOptions) => createWorker(hatchet, name, workerOptions),
    startRelay: (relayOptions) => startRelay({ ...relayOptions, hatchet }),
    schedules: createSchedules(hatchet),
    scheduleRunner: (scheduleRunnerOptions) => createScheduleRunner(hatchet, { ...scheduleRunnerOptions, source }),
  }
}
