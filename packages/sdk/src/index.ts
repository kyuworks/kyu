export {
  MESSAGE_NAME_PATTERN,
  createEnvelope,
  defineCommand,
  defineEvent,
  envelopeReadSchema,
  envelopeSchema,
  messageKindSchema,
  messageNameSchema,
  parseEnvelope,
  uuidv7,
} from '@kyuworks/schemas'
export type {
  CreateEnvelopeOptions,
  Envelope,
  EnvelopeData,
  EnvelopeMetadataFields,
  JsonObject,
  MessageData,
  MessageDataShape,
  MessageDefinition,
  MessageInput,
  MessageKind,
  MessageSchema,
  Unparsed,
} from '@kyuworks/schemas'
export { SDK_VERSION } from './version.js'
export { MIGRATIONS_DIRECTORY } from './migrations.js'

export { createKyu } from './createKyu.js'
export type { CreateKyuOptions, Kyu, KyuRelayOptions } from './createKyu.js'

export type { Queryable, QueryParam, QueryRows, RelayQueryable } from './db/queryable.js'

export {
  claimPendingRows,
  insertOutboxRow,
  markPublished,
  pruneCancelled,
  prunePublished,
  pruneRetired,
  recordPublishFailure,
  releaseClaims,
} from './outbox/outboxRepository.js'
export type {
  ClaimedRows,
  ClaimPendingRowsOptions,
  PruneCancelledOptions,
  PrunePublishedOptions,
  PruneRetiredOptions,
} from './outbox/outboxRepository.js'
export { OUTBOX_PRUNE_FLOOR_MS, pruneOutbox } from './outbox/pruneOutbox.js'
export type { OutboxPruneCounts, PruneOutboxOptions } from './outbox/pruneOutbox.js'

export { createPublisher, publishEnvelope } from './outbox/publish.js'
export type { CreatePublisherOptions, Publisher, PublisherOptions } from './outbox/publish.js'

export { onceById } from './outbox/onceById.js'
export type { OnceResult } from './outbox/onceById.js'

export { outboxRowSchema, processedRowSchema } from './outbox/rows.js'
export type { OutboxRow, ProcessedRow } from './outbox/rows.js'

export { ConcurrencyLimitStrategy, NonRetryableError, Or, Priority, createHatchetClient } from './hatchet.js'
export type { HatchetClient, HatchetClientConfig, HatchetClientOptions, Worker } from './hatchet.js'
// What `sleepFor`, every wait `timeout`, `executionTimeout` and `scheduleTimeout` take: the engine's own grammar.
export type { EngineDuration as Duration } from './consume/engineDuration.js'

export {
  CommandHasTwoSubscribersError,
  EnvelopeOptionsError,
  EnvelopeRejectedError,
  MessageDataError,
  MessageDefinitionError,
  RelayConnectionLostError,
  KyuError,
  ScheduleAlreadyExistsError,
  ScheduleMessageUnknownError,
  SubscriptionAlreadyBoundError,
  WaitArgumentRejectedError,
  WorkerStoppingError,
} from './errors.js'
export type { EnvelopeOptionIssue, MessageDataIssue } from './errors.js'

export { groupEnvelopesForPush, startRelay } from './relay/index.js'
export type { PushItem, Relay, RelayOptions, TickResult } from './relay/index.js'

export { TENANT_CONCURRENCY_KEY } from './consume/concurrency.js'
export type { ConcurrencyOption } from './consume/concurrency.js'

export type { HandlerContext, HandlerLogger } from './consume/handlerContext.js'

export { subscribe } from './consume/subscribe.js'
export type {
  MessageDefinitionList,
  MessageEnvelope,
  SubscribeListOptions,
  SubscribeOptions,
  SubscribedMessage,
  Subscription,
} from './consume/subscribe.js'
export type {
  RateLimitOption,
  RateLimitWindow,
  SharedTaskOptions,
  SubscriptionRateLimitOption,
} from './consume/taskOptions.js'

export { durable } from './consume/durable.js'
export type {
  DurableHandlerContext,
  DurableListOptions,
  DurableOptions,
  WaitForOptions,
  WaitForResult,
} from './consume/durable.js'

// MAX_FAN_OUT_CHILDREN/buildChildConditions/waitForChildMessages stay
// unexported: like readRunOutcomes, their parameter types name engine values
// a consumer cannot hold. Reach this through ctx.waitForChildren instead.
export type { ChildOutcome, WaitForChildrenOptions } from './consume/fanOut.js'

// MAX_WAIT_FOR_ANY_MESSAGES/buildAnyWaitConditions/waitForAnyMessage stay
// internal for the same reason fan-out's do: they need a DurableContext a
// consumer cannot hold. Reach this through ctx.waitForAny instead.
export type { MessageWait, WaitForAnyOptions, WaitForAnyResult } from './consume/waitAny.js'
export type { FieldMatch } from './consume/waitMatch.js'

// readRunOutcomes/toRunOutcome are not exported: their RunsReader parameter
// type is derived from HatchetClient and not exported either, so a consumer
// could not name it. Reach this through kyu.runs.forEnvelope instead.
export type {
  CancelRunsOptions,
  KyuRuns,
  ReadRunOutcomesOptions,
  RunOutcome,
  RunStatus,
} from './consume/runOutcomes.js'

// readUnsettledRunsInNamespace/cancelUnsettledRunsInNamespace/readUnsettledRunsForTenant/cancelUnsettledRunsForTenant
// are reached through kyu.runs.unsettledInNamespace/cancelUnsettledInNamespace/unsettledForTenant/cancelForTenant.
export type { CancelTenantRunsOptions, NamespaceRunsOptions } from './consume/namespaceRuns.js'

// pauseTenant/resumeTenant/isTenantPaused are reached through kyu.tenants.
export type { KyuTenants } from './outbox/tenantPause.js'

// readRunProgressForCorrelation/readRunWait are not exported for the same
// reason: reach this through kyu.runs.forCorrelation instead.
export type { RunProgress } from './consume/runProgress.js'
export type { RunWait } from './consume/runWaits.js'

export { createWorker } from './consume/worker.js'
export type { CreateWorkerOptions, KyuWorker } from './consume/worker.js'

// createSchedules/createScheduleRunner/SchedulesEngine/SCHEDULE_WORKFLOW_NAME/
// ScheduleTrigger are not exported: a consumer reaches them through
// kyu.schedules and kyu.scheduleRunner, never the Hatchet engine directly.
export type { ScheduleRunnerOptions } from './schedule/scheduleRunner.js'

export type { CreateScheduleOptions, KyuSchedules, Schedule } from './schedule/schedules.js'
