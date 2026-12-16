/**
 * @file src/acp/watch.ts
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

import type { TimelineItem } from '../threads.js'
import { messageChunk, type SessionUpdate } from './relay.js'

// Runs started in T3 Code rather than by a Linear prompt, shown in Linear as
// turns of their own: the quote of the message that started each one, the
// tool call that holds the worker's turn open while the run goes, the
// background entry that keeps the session alive while the run waits in T3,
// and the holding back of the reply so that the quote ends up in front of it. Every function
// here is pure; the effects live in `foreign.ts`.

/** The most characters of a quoted message shown in Linear. */
const QUOTE_LIMIT = 1000

/** The message id T3 gives the message an answer to a question becomes. */
const ANSWER_PREFIX = 'async-answer:'

/** The title of the tool call that stands for a run started in T3. */
const RUN_TITLE = 'Running in T3 Code'

/**
 * Tells whether a user message is an answer to a question, which T3 turns
 * into a message of its own when the answer starts a new run.
 *
 * @example
 * ```ts
 * import { isAnswer } from './watch.js'
 *
 * isAnswer({ position: 4, itemId: 'u2', runId: 'r2', type: 'user_message', status: 'completed', messageId: 'async-answer:q1' }) // => true
 * ```
 * @param item - The activity item.
 * @returns True for the message of an answer.
 */
export function isAnswer(item: TimelineItem): boolean {
  return (item.messageId ?? '').startsWith(ANSWER_PREFIX)
}

/**
 * Tells whether an item is the message that started a run nobody here knows
 * yet: a run started in T3, or by anything other than this process.
 *
 * @example
 * ```ts
 * import { startsNewRun } from './watch.js'
 *
 * startsNewRun({ position: 4, itemId: 'u2', runId: 'r2', type: 'user_message', status: 'completed' }, new Set(['r1'])) // => true
 * ```
 * @param item - The activity item.
 * @param known - The runs already known: this process's own, those relayed, and those there when the session opened.
 * @returns True for the first message of a new run.
 */
export function startsNewRun(item: TimelineItem, known: ReadonlySet<string>): boolean {
  return item.type === 'user_message' && item.runId !== undefined && item.runId !== null && !known.has(item.runId)
}

/**
 * Says where a message came from, in the words Linear shows above its quote.
 *
 * @param item - The user message.
 * @returns The words above the quote.
 */
function headingOf(item: TimelineItem): string {
  if (isAnswer(item)) return 'Answer given in T3 Code:'
  const typed = item.createdBy === 'user' && (item.creationSource === 'web' || item.creationSource === 'mobile')
  return typed ? 'Message typed in T3 Code:' : 'Message sent to the T3 thread:'
}

/**
 * Builds the quote of a message that reached the T3 thread from somewhere
 * other than this process, for Linear to show: every message that starts or
 * joins a run started outside Linear, and a message a person typed into a
 * run a Linear prompt started. This process's own messages, and the answers
 * it gave for the worker, are not quoted.
 *
 * @example
 * ```ts
 * import { quoteFor } from './watch.js'
 *
 * quoteFor({ position: 4, itemId: 'u2', runId: 'r2', type: 'user_message', status: 'completed', text: 'Rename it.', createdBy: 'user', creationSource: 'web' }, true) // => 'Message typed in T3 Code:\n\n> Rename it.'
 * ```
 * @param item - The activity item.
 * @param foreign - Whether the item belongs to a run started outside Linear.
 * @returns The quote, or undefined when the item is not quoted.
 */
export function quoteFor(item: TimelineItem, foreign: boolean): string | undefined {
  if (item.type !== 'user_message') return undefined
  if (!foreign && (isAnswer(item) || item.createdBy !== 'user')) return undefined
  const text = (item.text ?? '').trim()
  if (text === '') return undefined
  const shown = text.length > QUOTE_LIMIT ? text.slice(0, QUOTE_LIMIT).trimEnd() + '...' : text
  return headingOf(item) + '\n\n' + shown.split(/\r?\n/).map(
    /**
     * Marks one line as quoted.
     *
     * @param line - A line of the message.
     * @returns The line, quoted.
     */
    (line) => line === '' ? '>' : '> ' + line,
  ).join('\n')
}

/**
 * Names the tool call that stands for one stretch of a run started in T3.
 * A run that waited for an answer in T3 is shown again in a stretch of its
 * own once it goes on, under the next number.
 *
 * @example
 * ```ts
 * import { runCallId } from './watch.js'
 *
 * runCallId('r2', 1) // => 't3-run-r2'
 * runCallId('r2', 2) // => 't3-run-r2-2'
 * ```
 * @param runId - The T3 run.
 * @param stretch - Which stretch of the run, from 1.
 * @returns The tool call id.
 */
export function runCallId(runId: string, stretch: number): string {
  return 't3-run-' + runId + (stretch > 1 ? '-' + String(stretch) : '')
}

/**
 * Opens the tool call that holds the worker's turn open while a run started
 * in T3 goes: the worker ends a turn it did not start once 1.5 seconds pass
 * without an update, unless a tool call is still open.
 *
 * @example
 * ```ts
 * import { openRunCall } from './watch.js'
 *
 * openRunCall('t3-run-r2') // => { sessionUpdate: 'tool_call', toolCallId: 't3-run-r2', title: 'Running in T3 Code', kind: 'other', status: 'in_progress' }
 * ```
 * @param toolCallId - The tool call id, from {@link runCallId}.
 * @returns The update.
 */
export function openRunCall(toolCallId: string): SessionUpdate {
  return { sessionUpdate: 'tool_call', toolCallId, title: RUN_TITLE, kind: 'other', status: 'in_progress' }
}

/**
 * Closes the tool call of a run started in T3 with a status only, which the
 * worker does not take as the end of the reply before it.
 *
 * @example
 * ```ts
 * import { closeRunCall } from './watch.js'
 *
 * closeRunCall('t3-run-r2', 'cancelled') // => { sessionUpdate: 'tool_call_update', toolCallId: 't3-run-r2', status: 'cancelled' }
 * ```
 * @param toolCallId - The run's tool call, as {@link runCallId} names it.
 * @param status - How the run, or the relay of it, ended.
 * @returns The update.
 */
export function closeRunCall(toolCallId: string, status: 'completed' | 'failed' | 'cancelled'): SessionUpdate {
  return { sessionUpdate: 'tool_call_update', toolCallId, status }
}

/**
 * Maps how a T3 run ended to the status its tool call closes with.
 *
 * @example
 * ```ts
 * import { runCallStatus } from './watch.js'
 *
 * runCallStatus('interrupted') // => 'cancelled'
 * ```
 * @param status - The run's final status.
 * @returns `completed`, `failed`, or `cancelled` for a run stopped in T3.
 */
export function runCallStatus(status: string): 'completed' | 'failed' | 'cancelled' {
  if (status === 'completed' || status === 'idle') return 'completed'
  return status === 'failed' ? 'failed' : 'cancelled'
}

/**
 * Names the background entry of a run started in T3 that waits in T3 for an
 * approval or an answer. No tool call has this id, so the worker shows the
 * entry under its own title and offers its stop.
 *
 * @example
 * ```ts
 * import { waitCallId } from './watch.js'
 *
 * waitCallId('r2') // => 't3-wait-r2'
 * ```
 * @param runId - The T3 run.
 * @returns The background entry's id.
 */
export function waitCallId(runId: string): string {
  return 't3-wait-' + runId
}

/**
 * Reports a run started in T3 that waits in T3 as background work, so that
 * the worker keeps the session while nothing else holds it open. The entry
 * uses an id of its own, from {@link waitCallId}: the worker takes the title
 * and stop of a tool call it knows by the same id over the entry's own. Its
 * stop reaches this program as `tool_call/cancel`.
 *
 * @example
 * ```ts
 * import { backgroundOf } from './watch.js'
 *
 * backgroundOf('t3-wait-r2', 'Fix the login bug').background // => [{ type: 'tool_call', toolCallId: 't3-wait-r2', title: 'T3 Code run in Fix the login bug', capabilities: { cancel: {} } }]
 * ```
 * @param toolCallId - The entry's id.
 * @param threadTitle - The T3 thread's title.
 * @returns The update.
 */
export function backgroundOf(toolCallId: string, threadTitle: string): SessionUpdate {
  return { sessionUpdate: 'state_update', background: [{ type: 'tool_call', toolCallId, title: 'T3 Code run in ' + threadTitle, capabilities: { cancel: {} } }] }
}

/**
 * The update that says no background work is left.
 *
 * @example
 * ```ts
 * import { NO_BACKGROUND } from './watch.js'
 *
 * NO_BACKGROUND // => { sessionUpdate: 'state_update', background: [] }
 * ```
 */
export const NO_BACKGROUND: SessionUpdate = { sessionUpdate: 'state_update', background: [] }

/**
 * Tells whether the worker takes background work reports. The worker that
 * reads them says so by announcing `subagents` among its capabilities.
 *
 * @example
 * ```ts
 * import { takesBackground } from './watch.js'
 *
 * takesBackground({ subagents: {}, elicitation: { form: {} } }) // => true
 * takesBackground({}) // => false
 * ```
 * @param capabilities - The client capabilities from `initialize`.
 * @returns True when background work may be reported.
 */
export function takesBackground(capabilities: unknown): boolean {
  if (typeof capabilities !== 'object' || capabilities === null || !('subagents' in capabilities)) return false
  return typeof capabilities.subagents === 'object' && capabilities.subagents !== null
}

/** A message whose text is held back, so that quotes can go in front of it. */
interface HeldMessage {
  /** The message id the text goes out under. */
  readonly messageId: string
  /** The text held so far. */
  readonly text: string
  /** Whether part of the message already went out, so a quote can only follow it. */
  readonly continued: boolean
}

/**
 * The reply held back for quotes: the quotes still to show, the message held
 * since the first of them, and the message last sent.
 *
 * @example
 * ```ts
 * import { NOTHING_HELD, type Held } from './watch.js'
 *
 * const held: Held = NOTHING_HELD
 * ```
 */
export interface Held {
  /** The quotes still to show, oldest first. */
  readonly quotes: ReadonlyArray<string>
  /** The message held back, if any. */
  readonly message: HeldMessage | undefined
  /** The id of the message last sent since the last tool call, which the worker would post as the reply. */
  readonly last: string | undefined
}

/**
 * Nothing held and no quote to show.
 *
 * @example
 * ```ts
 * import { NOTHING_HELD } from './watch.js'
 *
 * NOTHING_HELD.quotes // => []
 * ```
 */
export const NOTHING_HELD: Held = { quotes: [], message: undefined, last: undefined }

/**
 * The state after a step of the holder, with the updates to send now.
 *
 * @example
 * ```ts
 * import { NOTHING_HELD, type HeldStep } from './watch.js'
 *
 * const step: HeldStep = { held: NOTHING_HELD, updates: [] }
 * ```
 */
export interface HeldStep {
  /** The new state. */
  readonly held: Held
  /** The updates to send now, in order. */
  readonly updates: ReadonlyArray<SessionUpdate>
}

/**
 * Adds a quote to show in front of the reply.
 *
 * @example
 * ```ts
 * import { holdQuote, NOTHING_HELD } from './watch.js'
 *
 * holdQuote(NOTHING_HELD, 'Message typed in T3 Code:\n\n> Hi').quotes.length // => 1
 * ```
 * @param held - The holder's state.
 * @param quote - The heading and quoted message.
 * @returns The new state.
 */
export function holdQuote(held: Held, quote: string): Held {
  return { ...held, quotes: [...held.quotes, quote] }
}

/**
 * Tells whether an update changes what a tool call shows, which makes the
 * worker take the text before it as a thought rather than the reply. A
 * status alone does not.
 *
 * @param update - An update on its way to the worker.
 * @returns True for a new tool call or a changed one.
 */
function endsReply(update: SessionUpdate): boolean {
  if (update['sessionUpdate'] === 'tool_call') return true
  if (update['sessionUpdate'] !== 'tool_call_update') return false
  return Object.keys(update).some(
    /**
     * Finds a key other than the id and status.
     *
     * @param key - A key of the update.
     * @returns True for a key that changes what the step shows.
     */
    (key) => key !== 'sessionUpdate' && key !== 'toolCallId' && key !== 'status',
  )
}

/**
 * The text of a message chunk.
 *
 * @param update - An `agent_message_chunk` update.
 * @returns Its text, or an empty string.
 */
function chunkText(update: SessionUpdate): string {
  const content = update['content']
  if (typeof content !== 'object' || content === null || !('text' in content)) return ''
  return typeof content.text === 'string' ? content.text : ''
}

/**
 * Passes one update on, or holds it back. With no quote to show, every
 * update goes out at once. Once there is one, message text is held so that
 * the quote can go in front of the reply; held text goes out as it was when
 * a tool call or another message would make the worker take it as a thought
 * anyway, and the quotes wait for the reply that follows.
 *
 * @example
 * ```ts
 * import { holdQuote, holdUpdate, NOTHING_HELD } from './watch.js'
 *
 * const step = holdUpdate(holdQuote(NOTHING_HELD, 'Message typed in T3 Code:\n\n> Hi'), { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'Hello' } })
 * step.updates // => []
 * ```
 * @param held - The holder's state.
 * @param update - The update to send.
 * @returns The new state and the updates to send now.
 */
export function holdUpdate(held: Held, update: SessionUpdate): HeldStep {
  const kind = update['sessionUpdate']
  const messageId = update['messageId']
  if (kind === 'agent_message_chunk' && typeof messageId === 'string') {
    if (held.quotes.length === 0 && held.message === undefined) return { held: { ...held, last: messageId }, updates: [update] }
    if (held.message?.messageId === messageId) return { held: { ...held, message: { ...held.message, text: held.message.text + chunkText(update) } }, updates: [] }
    const before = held.message === undefined ? [] : [messageChunk(held.message.messageId, held.message.text)]
    return { held: { ...held, message: { messageId, text: chunkText(update), continued: messageId === held.last }, last: undefined }, updates: before }
  }
  if (!endsReply(update)) return { held, updates: [update] }
  const before = held.message === undefined ? [] : [messageChunk(held.message.messageId, held.message.text)]
  return { held: { ...held, message: undefined, last: undefined }, updates: [...before, update] }
}

/**
 * Sends what is held, with the quotes in front of the reply: before a
 * message held whole, after one already partly sent, joined to the last
 * message sent when nothing is held, or as a message of their own under the
 * given id when nothing was sent since the last tool call.
 *
 * @example
 * ```ts
 * import { holdQuote, NOTHING_HELD, releaseHeld } from './watch.js'
 *
 * releaseHeld(holdQuote(NOTHING_HELD, 'Q'), 'n1').updates // => [{ sessionUpdate: 'agent_message_chunk', messageId: 'n1', content: { type: 'text', text: 'Q' } }]
 * ```
 * @param held - The holder's state.
 * @param messageId - The id for the quotes when there is no message to join.
 * @returns The emptied state and the updates to send.
 */
export function releaseHeld(held: Held, messageId: string): HeldStep {
  const quotes = held.quotes.join('\n\n')
  const message = held.message
  if (held.quotes.length === 0) {
    const updates = message === undefined ? [] : [messageChunk(message.messageId, message.text)]
    return { held: { ...NOTHING_HELD, last: message?.messageId ?? held.last }, updates }
  }
  if (message === undefined) {
    const update = held.last === undefined ? messageChunk(messageId, quotes) : messageChunk(held.last, '\n\n' + quotes)
    return { held: { ...NOTHING_HELD, last: held.last ?? messageId }, updates: [update] }
  }
  const text = message.continued ? message.text + '\n\n' + quotes : quotes + '\n\n' + message.text.replace(/^\n+/, '')
  return { held: { ...NOTHING_HELD, last: message.messageId }, updates: [messageChunk(message.messageId, text)] }
}
