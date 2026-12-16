/**
 * @file src/acp/relay.ts
 *
 * Copyright 2026 Jonathan Stevens trading as Resnovas. All rights reserved.
 * Licensed under the Fair Core License, Version 1.0, MIT Future License
 * (FCL-1.0-MIT); see LICENSE. You may not move, change, disable or circumvent
 * the licence key functionality, or modify any part of the software that the
 * licence key protects.
 *
 * Contributions are made under the Developer Certificate of Origin (DCO.md) and
 * the Contributing Guidelines (CONTRIBUTING.md), subject to the Code of Conduct
 * (CODE_OF_CONDUCT.md) and the Cooperation Commitment (COOPERATION_COMMITMENT.md).
 *
 * DELETING THIS NOTICE AUTOMATICALLY VOIDS YOUR LICENSE.
 */

import { Option, Schema } from 'effect'
import type { TimelineItem } from '../threads.js'

// Pure mapping from T3 activity items to ACP `session/update` payloads. T3
// rewrites an item in place as it grows, so each item's progress is kept by
// its id: text is sent once, as it grows, and a tool step opens once and
// closes once.

/**
 * The `update` object of one `session/update` notification.
 *
 * @example
 * ```ts
 * import type { SessionUpdate } from './relay.js'
 *
 * const update: SessionUpdate = { sessionUpdate: 'agent_message_chunk', messageId: 'i1', content: { type: 'text', text: 'Hello' } }
 * ```
 */
export type SessionUpdate = Readonly<Record<string, unknown>>

/** What has been sent for one item. */
interface ItemProgress {
  /** Characters of the item's text already sent, for messages. */
  readonly sent: number
  /** The tool step's state, for tool-like items. */
  readonly tool: 'none' | 'open' | 'closed'
  /** The title the tool step was opened with. */
  readonly title: string | undefined
  /** Whether a finished message was sent whole, so nothing more can come of it. */
  readonly done: boolean
}

/**
 * What the relay has sent for one prompt: progress by item id, the last plan,
 * the message the worker currently shows as the reply, and the error texts of
 * the run, used as the reason when it fails.
 *
 * @example
 * ```ts
 * import { emptyRelay, type RelayState } from './relay.js'
 *
 * const state: RelayState = emptyRelay
 * ```
 */
export interface RelayState {
  /** Progress by item id. */
  readonly items: ReadonlyMap<string, ItemProgress>
  /** The last plan sent, as JSON, so an unchanged plan is not sent again. */
  readonly plan: string | undefined
  /** The text of every error item, in order. */
  readonly errors: ReadonlyArray<string>
  /**
   * The message id of the finished message the worker would post as the
   * reply, when nothing has come after it. A sentence added under this id
   * joins the reply; under a new id it would replace it.
   */
  readonly reply: string | undefined
}

/**
 * The state before anything is sent.
 *
 * @example
 * ```ts
 * import { emptyRelay } from './relay.js'
 *
 * emptyRelay.items.size // => 0
 * ```
 */
export const emptyRelay: RelayState = { items: new Map(), plan: undefined, errors: [], reply: undefined }

/**
 * The state after a step, with the updates to send.
 *
 * @example
 * ```ts
 * import { emptyRelay, type RelayStep } from './relay.js'
 *
 * const step: RelayStep = { state: emptyRelay, updates: [] }
 * ```
 */
export interface RelayStep {
  /** The new state. */
  readonly state: RelayState
  /** The updates, in the order to send them. */
  readonly updates: ReadonlyArray<SessionUpdate>
}

/** The markers the worker reads in a reply; T3 text must not carry them to Linear. */
const STATUS_MARKERS = ['<!-- linear:status:waiting -->', '<!-- linear:status:quiet -->']

/** The text of a `dynamic_tool` item: the JSON of its tool name, input and output. */
const DynamicTool = Schema.parseJson(Schema.Struct({
  toolName: Schema.optional(Schema.String),
  input: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
}))
const decodeDynamicTool = Schema.decodeUnknownOption(DynamicTool)

/** The text of a `web_search` item: the JSON of its search patterns and results. */
const WebSearch = Schema.parseJson(Schema.Struct({ patterns: Schema.optional(Schema.Array(Schema.String)) }))
const decodeWebSearch = Schema.decodeUnknownOption(WebSearch)

/** The text of a `file_search` item: the JSON of its pattern and results. */
const FileSearch = Schema.parseJson(Schema.Struct({ pattern: Schema.optional(Schema.String) }))
const decodeFileSearch = Schema.decodeUnknownOption(FileSearch)

/** A JSON string literal, as it appears in a JSON text. */
const JsonString = Schema.parseJson(Schema.String)
const decodeJsonString = Schema.decodeUnknownOption(JsonString)

/** Item statuses after which an item does not change. */
const FINISHED_ITEM_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled', 'interrupted'])

/**
 * Removes the worker's status markers from text. While the text can still
 * grow, a trailing part that could become a marker is held back, so that a
 * marker arriving in pieces is never sent.
 *
 * @example
 * ```ts
 * import { stripStatusMarkers } from './relay.js'
 *
 * stripStatusMarkers('Done.<!-- linear:status:quiet -->', true) // => 'Done.'
 * stripStatusMarkers('Done. <!-- lin', false) // => 'Done. '
 * ```
 * @param text - Message text that may hold status markers.
 * @param final - Whether the text is complete.
 * @returns The text without markers.
 */
export function stripStatusMarkers(text: string, final: boolean): string {
  let result = text
  for (const marker of STATUS_MARKERS) result = result.split(marker).join('')
  if (final) return result
  const start = result.lastIndexOf('<')
  if (start === -1) return result
  const tail = result.slice(start)
  for (const marker of STATUS_MARKERS) {
    if (marker.startsWith(tail)) return result.slice(0, start)
  }
  return result
}

/**
 * Tells whether an item has finished, after which T3 does not change it.
 *
 * @example
 * ```ts
 * import { isFinished } from './relay.js'
 *
 * isFinished({ position: 1, itemId: 'c1', runId: 'r1', type: 'command_execution', status: 'failed' }) // => true
 * ```
 * @param item - The activity item to check.
 * @returns True when its status is final.
 */
export function isFinished(item: TimelineItem): boolean {
  return FINISHED_ITEM_STATUSES.has(item.status)
}

/**
 * Reads an item's progress, or the starting progress for a new item.
 *
 * @param state - The relay state.
 * @param itemId - The T3 id of the activity item.
 * @returns What was sent for it so far.
 */
function progressOf(state: RelayState, itemId: string): ItemProgress {
  return state.items.get(itemId) ?? { sent: 0, tool: 'none', title: undefined, done: false }
}

/**
 * Records an item's progress.
 *
 * @param state - The relay state.
 * @param itemId - The T3 id of the activity item.
 * @param progress - The new progress.
 * @returns The new state.
 */
function withProgress(state: RelayState, itemId: string, progress: ItemProgress): RelayState {
  const items = new Map(state.items)
  items.set(itemId, progress)
  return { ...state, items }
}

/**
 * Builds a message chunk.
 *
 * @example
 * ```ts
 * import { messageChunk } from './relay.js'
 *
 * messageChunk('i1', 'Hello') // => { sessionUpdate: 'agent_message_chunk', messageId: 'i1', content: { type: 'text', text: 'Hello' } }
 * ```
 * @param messageId - The message the text belongs to; a new id starts a new message.
 * @param text - The words to send.
 * @returns The update.
 */
export function messageChunk(messageId: string, text: string): SessionUpdate {
  return { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }
}

/**
 * The parts of a tool step the worker shows: what kind it is, its title, and
 * the command or files it worked on.
 */
interface ToolShape {
  /** The ACP tool kind. */
  readonly kind: string
  /** The title. */
  readonly title: string
  /** The arguments, when they say what the step did. */
  readonly rawInput: Readonly<Record<string, unknown>> | undefined
  /** The files the step touched. */
  readonly locations: ReadonlyArray<{ readonly path: string }> | undefined
}

/**
 * Reads the first line of an item's text.
 *
 * @param item - The activity item to read.
 * @returns The first line, trimmed, or an empty string.
 */
function firstLine(item: TimelineItem): string {
  return (item.text ?? '').split(/\r?\n/)[0]?.trim() ?? ''
}

/**
 * Picks a title: the item's own, else the fallback.
 *
 * @param item - The activity item to name.
 * @param fallback - The title to use when the item has none.
 * @returns The item's own title, or the fallback when it has none.
 */
function titleOr(item: TimelineItem, fallback: string): string {
  return item.title !== undefined && item.title !== null && item.title.trim() !== '' ? item.title.trim() : fallback
}

/**
 * Reads the first string a key holds in JSON text, also when the text was cut
 * after it. T3 writes these keys first, so the start of a long text has them.
 *
 * @param text - JSON text, whole or cut.
 * @param key - The key to read; an array value gives its first string.
 * @returns The string, or undefined when the text does not hold one.
 */
function leadingJsonString(text: string, key: string): string | undefined {
  const match = new RegExp('"' + key + '"\\s*:\\s*\\[?\\s*("(?:[^"\\\\]|\\\\.)*")').exec(text)
  if (match === null) return undefined
  const value = decodeJsonString(match[1] ?? '')
  return Option.isSome(value) && value.value.trim() !== '' ? value.value.trim() : undefined
}

/**
 * Describes a `dynamic_tool` item, whose text is the JSON of its tool name,
 * input and output. A cut text still gives the tool name, which T3 writes
 * first, but not the input; text with no name leaves the item's own title.
 *
 * @param item - The activity item to describe.
 * @returns The tool step's shape.
 */
function dynamicTool(item: TimelineItem): ToolShape {
  const text = item.text ?? ''
  const parsed = decodeDynamicTool(text)
  const name = Option.isSome(parsed) ? parsed.value.toolName : leadingJsonString(text, 'toolName')
  const input = Option.isSome(parsed) ? parsed.value.input : undefined
  return { kind: 'other', title: name !== undefined && name !== '' ? name : titleOr(item, 'Tool'), rawInput: input, locations: undefined }
}

/**
 * Takes the first pattern of a web search.
 *
 * @param search - The decoded web search text.
 * @param search.patterns - The search patterns, query first.
 * @returns The first pattern, if any.
 */
function firstPattern(search: { readonly patterns?: ReadonlyArray<string> | undefined }): Option.Option<string> {
  return Option.fromNullable(search.patterns?.[0])
}

/**
 * Takes the pattern of a file search.
 *
 * @param search - The decoded file search text.
 * @param search.pattern - The pattern searched for.
 * @returns The pattern, if any.
 */
function onePattern(search: { readonly pattern?: string | undefined }): Option.Option<string> {
  return Option.fromNullable(search.pattern)
}

/**
 * Describes a `web_search` or `file_search` item, whose text is the JSON of
 * its query or pattern and its results. The query is the title and the
 * input the worker shows; a cut text still gives it, since T3 writes it first.
 *
 * @param item - The activity item to describe.
 * @param kind - `fetch` for a web search, `search` for a file search.
 * @returns The tool step's shape.
 */
function searchTool(item: TimelineItem, kind: 'fetch' | 'search'): ToolShape {
  const text = item.text ?? ''
  const key = kind === 'fetch' ? 'query' : 'pattern'
  const parsed = kind === 'fetch'
    ? Option.flatMap(decodeWebSearch(text), firstPattern)
    : Option.flatMap(decodeFileSearch(text), onePattern)
  const found = Option.isSome(parsed) ? parsed.value.trim() : leadingJsonString(text, kind === 'fetch' ? 'patterns' : 'pattern')
  const query = found === undefined || found === '' ? undefined : found
  const fallback = query ?? (kind === 'fetch' ? 'Web search' : 'File search')
  return { kind, title: titleOr(item, fallback.slice(0, 200)), rawInput: query === undefined ? undefined : { [key]: query }, locations: undefined }
}

/**
 * Describes a tool-like item as a tool step, or gives nothing for any other
 * item. T3's MCP tools appear as `dynamic_tool`.
 *
 * @param item - The activity item to describe.
 * @returns The tool step's shape, or undefined.
 */
function toolShape(item: TimelineItem): ToolShape | undefined {
  switch (item.type) {
    case 'command_execution': {
      const command = firstLine(item).replace(/^\$ ?/, '')
      return {
        kind: 'execute',
        title: command === '' ? titleOr(item, 'Command') : command.slice(0, 200),
        rawInput: command === '' ? undefined : { command },
        locations: undefined,
      }
    }
    case 'file_change': {
      const path = firstLine(item)
      return { kind: 'edit', title: path === '' ? titleOr(item, 'File change') : path, rawInput: undefined, locations: path === '' ? undefined : [{ path }] }
    }
    case 'dynamic_tool':
      return dynamicTool(item)
    case 'web_search':
      return searchTool(item, 'fetch')
    case 'file_search':
      return searchTool(item, 'search')
    case 'subagent':
      return { kind: 'other', title: titleOr(item, 'Subagent'), rawInput: undefined, locations: undefined }
    case 'approval_request':
      return { kind: 'other', title: titleOr(item, 'Approval request in T3 Code'), rawInput: undefined, locations: undefined }
    case 'user_input_request':
      return { kind: 'other', title: titleOr(item, 'Question in T3 Code'), rawInput: undefined, locations: undefined }
    default:
      return undefined
  }
}

/**
 * The ACP status that closes a finished tool step.
 *
 * @param status - The item's T3 status.
 * @returns `completed` for a completed item, `failed` for any other final status.
 */
function closingStatus(status: string): 'completed' | 'failed' {
  return status === 'completed' ? 'completed' : 'failed'
}

/**
 * Relays a tool-like item: opens its step the first time it is seen, updates
 * the title once the command is known, and closes the step when the item
 * finishes.
 *
 * @param state - What has been sent so far for this prompt.
 * @param item - The activity item as T3 last read it.
 * @param shape - The item as a tool step.
 * @returns The new state and updates.
 */
function relayTool(state: RelayState, item: TimelineItem, shape: ToolShape): RelayStep {
  const progress = progressOf(state, item.itemId)
  if (progress.tool === 'closed') return { state, updates: [] }
  const updates: Array<SessionUpdate> = []
  const details = {
    ...(shape.rawInput === undefined ? {} : { rawInput: shape.rawInput }),
    ...(shape.locations === undefined ? {} : { locations: shape.locations }),
  }
  if (progress.tool === 'none') {
    updates.push({ sessionUpdate: 'tool_call', toolCallId: item.itemId, title: shape.title, kind: shape.kind, status: 'in_progress', ...details })
  } else if (progress.title !== shape.title && item.textTruncated !== true) {
    // A cut text may lack what named the step; only a whole one renames it.
    updates.push({ sessionUpdate: 'tool_call_update', toolCallId: item.itemId, title: shape.title, ...details })
  }
  const finished = isFinished(item)
  if (finished) updates.push({ sessionUpdate: 'tool_call_update', toolCallId: item.itemId, status: closingStatus(item.status) })
  const next = withProgress(state, item.itemId, { ...progress, tool: finished ? 'closed' : 'open', title: shape.title })
  // A new tool step ends the reply so far: the worker posts only what comes after it.
  return { state: progress.tool === 'none' ? { ...next, reply: undefined } : next, updates }
}

/**
 * Relays an assistant message: sends only the text not sent before, with the
 * item id as its message id. Once the message is finished and sent, it is the
 * reply, and nothing more is read for it.
 *
 * @param state - What has been sent so far for this prompt.
 * @param item - The item, with its whole text.
 * @returns The new state and updates.
 */
function relayMessage(state: RelayState, item: TimelineItem): RelayStep {
  const progress = progressOf(state, item.itemId)
  if (progress.done) return { state, updates: [] }
  const finished = isFinished(item)
  const text = stripStatusMarkers(item.text ?? '', finished)
  const grew = text.length > progress.sent
  if (!grew && !finished) return { state, updates: [] }
  const sent = Math.max(progress.sent, text.length)
  const next = withProgress(state, item.itemId, { ...progress, sent, done: finished })
  // A message still growing is the reply only once it ends; an empty one never is.
  const reply = finished && sent > 0 ? item.itemId : grew ? undefined : state.reply
  return { state: { ...next, reply }, updates: grew ? [messageChunk(item.itemId, text.slice(progress.sent))] : [] }
}

/**
 * Adds one sentence for the worker. After a finished message it joins that
 * message, so the worker posts both; otherwise it starts a message of its own
 * under the given id, which later sentences join.
 *
 * @example
 * ```ts
 * import { emptyRelay, sentence } from './relay.js'
 *
 * sentence(emptyRelay, 'n1', 'The run stopped.').updates // => [{ sessionUpdate: 'agent_message_chunk', messageId: 'n1', content: { type: 'text', text: 'The run stopped.' } }]
 * ```
 * @param state - What has been sent so far for this prompt.
 * @param messageId - The message id to use when there is no reply to join.
 * @param text - The words to send, without leading blank lines.
 * @returns The new state and the update to send.
 */
export function sentence(state: RelayState, messageId: string, text: string): RelayStep {
  if (state.reply !== undefined) return { state, updates: [messageChunk(state.reply, '\n\n' + text)] }
  return { state: { ...state, reply: messageId }, updates: [messageChunk(messageId, text)] }
}

/**
 * Relays an item once: a thought marker for reasoning, a sentence for an error
 * or a notice, joined to the reply when there is one, so the worker does not
 * post the sentence in place of the reply. Errors are also kept as the run's
 * failure reason.
 *
 * @param state - What has been sent so far for this prompt.
 * @param item - The activity item as T3 last read it.
 * @returns The new state and updates.
 */
function relayOnce(state: RelayState, item: TimelineItem): RelayStep {
  const progress = progressOf(state, item.itemId)
  if (progress.sent > 0) return { state, updates: [] }
  const text = stripStatusMarkers(item.text ?? '', true).trim()
  if (item.type === 'reasoning') {
    const thought = withProgress(state, item.itemId, { ...progress, sent: 1 })
    return { state: { ...thought, reply: undefined }, updates: [{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking' } }] }
  }
  if (text === '') return { state, updates: [] }
  const marked = withProgress(state, item.itemId, { ...progress, sent: 1 })
  if (item.type === 'error') return sentence({ ...marked, errors: [...marked.errors, text] }, item.itemId, 'T3 Code reported an error: ' + text)
  // A notice's title is its short form (for example "MCP server x failed to
  // start"); its text can hold a long provider error that means little in Linear.
  const title = item.title?.trim() ?? ''
  return sentence(marked, item.itemId, 'T3 Code notice: ' + (title === '' ? text : title))
}

/**
 * Maps a T3 to-do status to the plan status the worker reads.
 *
 * @param status - The status in the brackets of a to-do line.
 * @returns `pending`, `in_progress` or `completed`.
 */
function planStatus(status: string): 'pending' | 'in_progress' | 'completed' {
  const normal = status.trim().toLowerCase().replace(/[\s_-]+/g, '')
  if (normal === 'completed' || normal === 'done' || normal === 'complete') return 'completed'
  if (normal === 'inprogress' || normal === 'active' || normal === 'running') return 'in_progress'
  return 'pending'
}

/**
 * Reads the steps of a `todo_list` item, whose text has lines `[status] text`.
 *
 * @example
 * ```ts
 * import { planEntries } from './relay.js'
 *
 * planEntries('Plan\n[completed] Reproduce\n[in_progress] Fix') // => [{ content: 'Reproduce', status: 'completed' }, { content: 'Fix', status: 'in_progress' }]
 * ```
 * @param text - The item's text.
 * @returns The plan entries, at most 100, each at most 10000 characters.
 */
export function planEntries(text: string): ReadonlyArray<{ readonly content: string; readonly status: string }> {
  const entries: Array<{ readonly content: string; readonly status: string }> = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*\[([^\]]+)\]\s+(.+?)\s*$/.exec(line)
    if (match === null || entries.length >= 100) continue
    entries.push({ content: (match[2] ?? '').slice(0, 10_000), status: planStatus(match[1] ?? '') })
  }
  return entries
}

/**
 * Relays a to-do list as a plan, when its steps changed since the last plan.
 *
 * @param state - What has been sent so far for this prompt.
 * @param item - The activity item as T3 last read it.
 * @returns The new state and updates.
 */
function relayPlan(state: RelayState, item: TimelineItem): RelayStep {
  const entries = planEntries(item.text ?? '')
  if (entries.length === 0) return { state, updates: [] }
  const plan = JSON.stringify(entries)
  if (plan === state.plan) return { state, updates: [] }
  return { state: { ...state, plan }, updates: [{ sessionUpdate: 'plan', entries }] }
}

/**
 * Relays one activity item: an assistant message as message chunks, reasoning
 * as one thought marker, a tool-like item as a tool step, a to-do list as a
 * plan, and an error or notice as one sentence. User messages, proposed plans
 * and other items give nothing. An item whose text was cut must be passed with
 * its whole text.
 *
 * @example
 * ```ts
 * import { emptyRelay, relayItem } from './relay.js'
 *
 * relayItem(emptyRelay, { position: 1, itemId: 'i1', runId: 'r1', type: 'assistant_message', status: 'running', text: 'Hi' }).updates.length // => 1
 * ```
 * @param state - What has been sent so far for this prompt.
 * @param item - The activity item as T3 last read it.
 * @returns The new state and the updates to send.
 */
export function relayItem(state: RelayState, item: TimelineItem): RelayStep {
  if (item.type === 'assistant_message') return relayMessage(state, item)
  if (item.type === 'reasoning' || item.type === 'error' || item.type === 'system_notice') return relayOnce(state, item)
  if (item.type === 'todo_list') return relayPlan(state, item)
  const shape = toolShape(item)
  return shape === undefined ? { state, updates: [] } : relayTool(state, item, shape)
}

/**
 * Closes every tool step still open, so that the worker sees each one end
 * before the prompt is answered.
 *
 * @example
 * ```ts
 * import { closeOpenTools, emptyRelay } from './relay.js'
 *
 * closeOpenTools(emptyRelay, 'failed').updates // => []
 * ```
 * @param state - The relay state.
 * @param status - The status to close them with.
 * @returns The new state and the updates to send.
 */
export function closeOpenTools(state: RelayState, status: 'completed' | 'failed'): RelayStep {
  const updates: Array<SessionUpdate> = []
  const items = new Map(state.items)
  for (const [itemId, progress] of state.items) {
    if (progress.tool !== 'open') continue
    updates.push({ sessionUpdate: 'tool_call_update', toolCallId: itemId, status })
    items.set(itemId, { ...progress, tool: 'closed' })
  }
  return { state: { ...state, items }, updates }
}

/**
 * Tells whether an item's cut text must be read whole before it is relayed:
 * a message, which is sent whole, until it has been; a to-do list, whose
 * steps make the plan; and an MCP tool step not yet opened, whose input is in
 * its JSON text. Any other item, and a tool step already open, is made from
 * the start of the text, which a cut item still has.
 *
 * @example
 * ```ts
 * import { emptyRelay, needsWholeText } from './relay.js'
 *
 * needsWholeText(emptyRelay, { position: 1, itemId: 'c1', runId: 'r1', type: 'command_execution', status: 'running', textTruncated: true }) // => false
 * ```
 * @param state - What has been sent so far for this prompt.
 * @param item - The activity item as T3 last read it.
 * @returns True when the rest of the text has to be read.
 */
export function needsWholeText(state: RelayState, item: TimelineItem): boolean {
  if (item.textTruncated !== true) return false
  const progress = progressOf(state, item.itemId)
  if (item.type === 'assistant_message') return !progress.done
  return item.type === 'todo_list' || (item.type === 'dynamic_tool' && progress.tool === 'none')
}

/** The item types whose text streams in place, so the read position waits before them. */
const STREAMING_TYPES: ReadonlySet<string> = new Set(['assistant_message', 'reasoning'])

/**
 * Tells whether a relayed item that is not finished keeps the read position
 * before it. Only a message or a thought still streaming does. Any other open
 * item, such as a long command, a to-do list T3 keeps open for the whole run
 * or a question waiting for an answer, may stay open for a long time, so it
 * is read again by its id instead.
 *
 * @example
 * ```ts
 * import { holdsCursor } from './relay.js'
 *
 * holdsCursor({ position: 1, itemId: 't1', runId: 'r1', type: 'todo_list', status: 'running' }) // => false
 * holdsCursor({ position: 2, itemId: 'a1', runId: 'r1', type: 'assistant_message', status: 'running' }) // => true
 * ```
 * @param item - The activity item as T3 last read it.
 * @returns True when the item can still change and must be read again from its position.
 */
export function holdsCursor(item: TimelineItem): boolean {
  return !isFinished(item) && STREAMING_TYPES.has(item.type)
}

/**
 * Tells whether an open item of a relayed run is read again by its id on the
 * next pass, because it does not hold the read position. A user message is
 * never relayed, so it is not watched.
 *
 * @example
 * ```ts
 * import { readAgainById } from './relay.js'
 *
 * readAgainById({ position: 3, itemId: 'c1', runId: 'r1', type: 'command_execution', status: 'running' }) // => true
 * ```
 * @param item - The activity item as T3 last read it.
 * @returns True for an open item to read again by its id.
 */
export function readAgainById(item: TimelineItem): boolean {
  return !isFinished(item) && !holdsCursor(item) && item.type !== 'user_message'
}

/**
 * Picks the thread address to show in Linear: a plain `https` address as T3
 * gives it, or the `https` address inside a Markdown link. An address of T3's
 * own scheme, which only the T3 app opens, is left out.
 *
 * @example
 * ```ts
 * import { threadLink } from './relay.js'
 *
 * threadLink('https://app.t3.codes/threads/env/thr-1') // => 'https://app.t3.codes/threads/env/thr-1'
 * threadLink('[Fix it](t3-thread://v2/env/thr-1)') // => undefined
 * ```
 * @param link - The thread's link as T3 reads it back, if any.
 * @returns The `https` address, or undefined.
 */
export function threadLink(link: string | null | undefined): string | undefined {
  if (link === undefined || link === null) return undefined
  const trimmed = link.trim()
  const address = /^https:\/\/\S+$/.test(trimmed) ? trimmed : /\]\((https:\/\/[^\s)]+)\)/.exec(trimmed)?.[1] ?? /<(https:\/\/[^\s>]+)>/.exec(trimmed)?.[1]
  return address
}

/**
 * Moves the read position past the items that can no longer change. The
 * position stays before the first unfinished item of a relayed run, because
 * T3 rewrites an item in place as it grows; items of other runs, user
 * messages and open items read again by their id never hold it back. When
 * the known runs are given, the message that starts a run none of them is,
 * and that is not relayed, holds the position too, so that the run is found
 * and relayed from its start later.
 *
 * @example
 * ```ts
 * import { advanceCursor } from './relay.js'
 *
 * advanceCursor(4, [{ position: 5, itemId: 'a', runId: 'r1', type: 'command_execution', status: 'completed' }, { position: 6, itemId: 'b', runId: 'r1', type: 'assistant_message', status: 'running' }], new Set(['r1'])) // => 5
 * ```
 * @param cursor - The current position.
 * @param items - The items read after it, oldest first.
 * @param runIds - The runs being relayed.
 * @param known - The runs known not to be new, when new runs are looked for.
 * @returns The new position.
 */
export function advanceCursor(cursor: number, items: ReadonlyArray<TimelineItem>, runIds: ReadonlySet<string>, known?: ReadonlySet<string>): number {
  let position = cursor
  for (const item of items) {
    const runId = item.runId ?? null
    const relayed = runId !== null && runIds.has(runId)
    if (relayed && holdsCursor(item)) return position
    if (known !== undefined && runId !== null && !relayed && !known.has(runId) && item.type === 'user_message') return position
    position = Math.max(position, item.position)
  }
  return position
}
