import type { Envelope, EnvelopeMetadataFields, MessageDataShape } from '@kyuworks/schemas'
import type { Context, JsonObject } from '../hatchet.js'

export interface HandlerLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
  debug(message: string): void
}

/** `TEnvelope` is set by a subscription to several definitions: one envelope type per definition, narrowed on `name`. */
export interface HandlerContext<
  TData extends MessageDataShape,
  TEnvelope extends Envelope<MessageDataShape> = Envelope<TData>,
> {
  envelope: TEnvelope
  /** Decoded from the engine's `additionalMetadata`; `runHandler` has already checked its `envelopeId` and `tenantId` agree with `envelope`. */
  metadata: EnvelopeMetadataFields
  /** Application-level retries only; an engine reassignment of a durable run re-enters the handler with this unchanged. */
  retryCount: number
  runId: string
  /**
   * Aborts when the engine cancels this run (coalescing, timeout, manual cancel).
   * A durable handler's eviction — the normal park before a sleep or wait — aborts
   * the same controller; do not treat that abort as a cancellation to compensate for.
   */
  signal: AbortSignal
  logger: HandlerLogger
}

// Arrow wrappers, not unbound methods; the engine's logger returns a promise the handler need not await.
export function buildHandlerContext<TData extends MessageDataShape>(
  envelope: Envelope<TData>,
  metadata: EnvelopeMetadataFields,
  hatchetContext: Context<JsonObject>,
): HandlerContext<TData> {
  return {
    envelope,
    metadata,
    retryCount: hatchetContext.retryCount(),
    runId: hatchetContext.workflowRunId(),
    signal: hatchetContext.abortController.signal,
    logger: {
      info: (message) => {
        void hatchetContext.logger.info(message)
      },
      warn: (message) => {
        void hatchetContext.logger.warn(message)
      },
      error: (message) => {
        void hatchetContext.logger.error(message)
      },
      debug: (message) => {
        void hatchetContext.logger.debug(message)
      },
    },
  }
}
