import { EnvelopeMetadataError, fromEnvelopeMetadata, parseEnvelopeSafe, validateStandard } from '@kyuworks/schemas'
import type {
  Envelope,
  EnvelopeMetadataFields,
  MessageData,
  MessageDataShape,
  MessageDefinition,
  MessageKind,
  MessageSchema,
  Unparsed,
} from '@kyuworks/schemas'
import { EnvelopeRejectedError, KyuError } from '../errors.js'
import type { Context, CreateTaskWorkflowOpts, HatchetClient, JsonObject, TaskWorkflowDeclaration } from '../hatchet.js'
import { buildHandlerContext } from './handlerContext.js'
import type { HandlerContext } from './handlerContext.js'
import { applySharedTaskOptions, assertSubscriptionName } from './taskOptions.js'
import type { SharedTaskOptions } from './taskOptions.js'

export interface SubscribeOptions<
  TData extends MessageDataShape,
  TEnvelope extends Envelope<MessageDataShape> = Envelope<TData>,
> extends SharedTaskOptions {
  /** Lowercase letters, digits, `-` or `_`, starting with a letter: the engine lowercases the registered name, and this rule stays narrower than that on purpose. */
  name: string
  handler: (ctx: HandlerContext<TData, TEnvelope>) => Promise<void> | void
}

/** The definitions one subscription listens to. Each name and version appears once; two versions of one name may share it. */
export type MessageDefinitionList = readonly [MessageDefinition, ...MessageDefinition[]]

/** The envelope a definition delivers, its `name` narrowed to the definition's, so a union of them narrows on `name`. */
export type MessageEnvelope<TDefinition> =
  TDefinition extends MessageDefinition<MessageSchema, infer N>
    ? Envelope<MessageData<TDefinition>> & { name: N }
    : never

/** The options of a subscription to several definitions: the handler gets one envelope, typed as whichever definition it matched. */
export type SubscribeListOptions<D extends MessageDefinitionList> = SubscribeOptions<
  MessageData<D[number]>,
  MessageEnvelope<D[number]>
>

export interface SubscribedMessage {
  kind: MessageKind
  name: string
}

export interface Subscription {
  name: string
  /** The first definition's; `messages` lists every one. */
  kind: MessageKind
  /** The first definition's; `messages` lists every one. */
  messageName: string
  messages: readonly SubscribedMessage[]
  workflow: TaskWorkflowDeclaration
  /**
   * Set by `durable()` only. `KyuWorker.stop()` calls it before the engine's
   * own stop, so a wait entered afterwards fails fast instead of hanging on a
   * stopped durable listener. One-way: build one subscription per worker —
   * `createWorker` refuses a second bind.
   */
  stopDurableWaits?: () => void
}

function describeDefinition(message: { kind: MessageKind; name: string; version: number }): string {
  return `${message.kind} ${message.name} v${message.version}`
}

// Every mismatch is an `EnvelopeRejectedError`, non-retryable: redelivering
// the same bad payload fails the same way.
async function decodeAgainst<S extends MessageSchema>(
  definitions: readonly MessageDefinition<S>[],
  input: Unparsed,
): Promise<Envelope<MessageData<MessageDefinition<S>>>> {
  const parsed = parseEnvelopeSafe(input)
  if (!parsed.ok) {
    const summary = parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
    throw new EnvelopeRejectedError(`payload does not match the envelope schema: ${summary}`)
  }

  const envelope = parsed.envelope
  const definition = definitions.find(
    (candidate) =>
      envelope.name === candidate.name && envelope.version === candidate.version && envelope.kind === candidate.kind,
  )
  if (definition === undefined) {
    throw new EnvelopeRejectedError(
      `expected ${definitions.map(describeDefinition).join(' or ')}, got ${describeDefinition(envelope)}`,
      envelope.id,
    )
  }

  try {
    const data = await validateStandard(definition.data, envelope.data)
    return { ...envelope, data }
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : 'message data failed validation'
    throw new EnvelopeRejectedError(reason, envelope.id)
  }
}

export async function decodeIncomingEnvelope<S extends MessageSchema>(
  definition: MessageDefinition<S>,
  input: Unparsed,
): Promise<Envelope<MessageData<MessageDefinition<S>>>> {
  return decodeAgainst([definition], input)
}

/** Decodes against whichever definition in the list the envelope names, version and kind included. */
export async function decodeIncomingEnvelopeFromList(
  definitions: MessageDefinitionList,
  input: Unparsed,
): Promise<Envelope<MessageDataShape>> {
  return decodeAgainst(definitions, input)
}

// The trust edge for the engine's string metadata map: metadata that does not
// describe its own payload never comes from `publish()`, so it is rejected.
export function decodeAndCheckMetadata(
  hatchetContext: Context<JsonObject>,
  envelope: Envelope<MessageDataShape>,
): EnvelopeMetadataFields {
  let metadata: EnvelopeMetadataFields
  try {
    metadata = fromEnvelopeMetadata(hatchetContext.additionalMetadata())
  } catch (cause) {
    if (!(cause instanceof EnvelopeMetadataError)) throw cause
    throw new EnvelopeRejectedError(cause.message, envelope.id, { cause })
  }
  if (metadata.envelopeId !== envelope.id) {
    throw new EnvelopeRejectedError(
      `additionalMetadata envelopeId ${metadata.envelopeId} does not match envelope id ${envelope.id}`,
      envelope.id,
    )
  }
  if (metadata.tenantId !== envelope.tenantId) {
    throw new EnvelopeRejectedError(
      `additionalMetadata tenantId ${String(metadata.tenantId)} does not match envelope tenantId ${String(envelope.tenantId)}`,
      envelope.id,
    )
  }
  return metadata
}

/** One definition or a list, as a list; refuses an empty list or a name and version given twice. */
export function toDefinitionList(target: MessageDefinition | MessageDefinitionList): MessageDefinitionList {
  if ('name' in target) return [target]
  if (target.length === 0) throw new KyuError('a subscription needs at least one message definition')
  const seen = new Set<string>()
  for (const definition of target) {
    const key = `${definition.name} v${definition.version}`
    if (seen.has(key)) throw new KyuError(`a subscription lists ${key} twice`)
    seen.add(key)
  }
  return target
}

export interface SubscriptionRegistration {
  onEvents: string[]
  subscription: Omit<Subscription, 'workflow'>
}

/** Builds the task's `onEvents` and the returned `Subscription` fields: `subscribe()` and `durable()` share them. */
export function describeSubscription(name: string, definitions: MessageDefinitionList): SubscriptionRegistration {
  const [first] = definitions
  return {
    // The engine triggers on the event key, which is the name alone; two versions of one name share it.
    onEvents: [...new Set(definitions.map((definition) => definition.name))],
    subscription: {
      name,
      kind: first.kind,
      messageName: first.name,
      messages: definitions.map((definition) => ({ kind: definition.kind, name: definition.name })),
    },
  }
}

async function runHandler(
  definitions: MessageDefinitionList,
  handler: SubscribeOptions<MessageDataShape>['handler'],
  input: JsonObject,
  hatchetContext: Context<JsonObject>,
): Promise<void> {
  // Not caught here: a throw retries, an `EnvelopeRejectedError` does not.
  const envelope = await decodeIncomingEnvelopeFromList(definitions, input)
  const metadata = decodeAndCheckMetadata(hatchetContext, envelope)
  await handler(buildHandlerContext(envelope, metadata, hatchetContext))
}

/**
 * Subscribes one workflow to one definition, or to a list of them. With a list, every name triggers the workflow,
 * each delivery is still one envelope decoded against the definition it names, and the handler narrows on
 * `ctx.envelope.name`. Options apply to every delivery alike.
 */
export function subscribe<S extends MessageSchema>(
  hatchet: HatchetClient,
  definition: MessageDefinition<S>,
  options: SubscribeOptions<MessageData<MessageDefinition<S>>>,
): Subscription
export function subscribe<const D extends MessageDefinitionList>(
  hatchet: HatchetClient,
  definitions: D,
  options: SubscribeListOptions<D>,
): Subscription
export function subscribe(
  hatchet: HatchetClient,
  target: MessageDefinition | MessageDefinitionList,
  options: SubscribeOptions<MessageDataShape>,
): Subscription {
  return subscribeToDefinitions(hatchet, target, options)
}

/** `subscribe()` without its overloads, for `createKyu`'s bound method. */
export function subscribeToDefinitions(
  hatchet: HatchetClient,
  target: MessageDefinition | MessageDefinitionList,
  options: SubscribeOptions<MessageDataShape>,
): Subscription {
  assertSubscriptionName(options.name)
  const definitions = toDefinitionList(target)
  const { onEvents, subscription } = describeSubscription(options.name, definitions)

  const taskOptions: CreateTaskWorkflowOpts<JsonObject, void> = {
    name: options.name,
    onEvents,
    fn: (input: JsonObject, ctx: Context<JsonObject>) => runHandler(definitions, options.handler, input, ctx),
  }

  applySharedTaskOptions(taskOptions, options, hatchet)

  const workflow = hatchet.task<JsonObject, void>(taskOptions)

  return { ...subscription, workflow }
}
