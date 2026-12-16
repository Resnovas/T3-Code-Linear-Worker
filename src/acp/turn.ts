/**
 * @file src/acp/turn.ts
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

import { Deferred, Effect, Ref } from 'effect'
import { randomUUID } from 'node:crypto'
import type { McpCallFailed } from '../errors.js'
import { linkCall } from '../reconnect.js'
import type { T3Client } from '../t3-client.js'
import { readActivity, readItemText, type Timeline, type TimelineItem } from '../threads.js'
import type { Watch } from './foreign.js'
import type { QuestionDesk } from './pending.js'
import { advanceCursor, closeOpenTools, emptyRelay, isFinished, needsWholeText, readAgainById, type RelayState, relayItem, sentence, type SessionUpdate, threadLink } from './relay.js'
import type { Emit, ThreadSession } from './session.js'
import { type Held, holdQuote, holdUpdate, isAnswer, NOTHING_HELD, quoteFor, releaseHeld, startsNewRun } from './watch.js'

// One relay of T3 activity to the worker: a Linear prompt's turn, or a run
// started in T3 shown as a turn of its own. Each reads the thread's activity
// after a position, relays the items of the runs it follows, and sends every
// update through a holder that puts quotes of messages from T3 in front of
// the reply.

/**
 * How long one `t3_thread_wait` call waits for the run, in milliseconds.
 *
 * @example
 * ```ts
 * import { WAIT_MS } from './turn.js'
 *
 * WAIT_MS // => 1000
 * ```
 */
export const WAIT_MS = 1000

/**
 * How many waits in a row may find the run blocked on an answer in T3 before
 * the turn ends: the run itself waiting, or the run queued behind a run that
 * is waiting.
 *
 * @example
 * ```ts
 * import { WAITING_POLLS } from './turn.js'
 *
 * WAITING_POLLS // => 10
 * ```
 */
export const WAITING_POLLS = 10

/** Run statuses of a run that has not started yet. */
const NOT_STARTED: ReadonlySet<string> = new Set(['preparing', 'queued'])

/** The most activity pages one pass reads, a bound against a page that never ends. */
const MAX_PAGES = 100

/** The most extra reads that fetch the rest of one cut item. */
const MAX_TEXT_READS = 50

/**
 * Adds the thread's address to a sentence that sends the user to T3, when T3
 * gives an `https` address for it.
 *
 * @example
 * ```ts
 * import { withLink } from './turn.js'
 *
 * withLink('Answer it in T3 Code.', { threadId: 't1', title: 'Fix', status: 'waiting', itemCount: 3, link: 'https://app.t3.codes/threads/env/t1' }) // => 'Answer it in T3 Code. The thread is at https://app.t3.codes/threads/env/t1 .'
 * ```
 * @param text - The sentence.
 * @param thread - The thread as last read.
 * @returns The sentence, with the address when there is one.
 */
export function withLink(text: string, thread: Timeline['thread']): string {
  const link = threadLink(thread.link)
  return link === undefined ? text : text + ' The thread is at ' + link + ' .'
}

/**
 * One relay in progress: the session, the way out to the worker and what has
 * been relayed.
 *
 * @example
 * ```ts
 * import type { Turn } from './turn.js'
 *
 * const threadOf = (turn: Turn) => turn.session.threadId
 * ```
 */
export interface Turn {
  /** The session. */
  readonly session: ThreadSession
  /** Sends one update. */
  readonly emit: Emit
  /** What has been relayed so far. */
  readonly relay: Ref.Ref<RelayState>
  /** The reply held back for quotes of messages from T3. */
  readonly held: Ref.Ref<Held>
  /** The run being relayed, once the message is sent. */
  readonly run: Ref.Ref<string | undefined>
  /** Whether the message has gone to T3, so a run may exist even before its id is known. */
  readonly sending: Ref.Ref<boolean>
  /** Completed once the send has ended, either way, and any run id is recorded. */
  readonly sent: Deferred.Deferred<void>
  /** The questions the run asks, shown to the worker; absent when the worker takes no forms. */
  readonly desk: QuestionDesk | undefined
  /** The whole text read so far of each cut item, so a growing one is read on from where the last read ended. */
  readonly texts: Map<string, string>
  /** Whether a run started in T3 that this relay meets is relayed with it, as a Linear prompt's turn does. */
  readonly adopt: boolean
  /** The runs started in T3 this relay took on, which may still be going when it ends. */
  readonly adopted: Set<string>
  /** The thread as the last read described it. */
  readonly thread: Ref.Ref<Timeline['thread'] | undefined>
  /** The open items of the relayed runs read again by id, as an earlier relay may have left them. */
  readonly watched: Set<string>
  /** The run of each item read again by id. */
  readonly itemRuns: Map<string, string>
  /** The user messages this relay has met, each of which ends what was said before it. */
  readonly met: Set<string>
}

/**
 * Starts a relay.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import type { ThreadSession } from './session.js'
 * import { makeTurn } from './turn.js'
 *
 * const make = (session: ThreadSession) => makeTurn(session, () => Effect.void, undefined, true)
 * ```
 * @param session - The open thread session.
 * @param emit - Sends one update to the worker.
 * @param desk - The questions desk, when the worker is asked T3's questions.
 * @param adopt - Whether runs started in T3 that the relay meets are relayed with it.
 * @returns The relay, with nothing relayed yet.
 */
export function makeTurn(session: ThreadSession, emit: Emit, desk: QuestionDesk | undefined, adopt: boolean): Effect.Effect<Turn> {
  return Effect.gen(
    /**
     * Creates the relay's references.
     *
     * @returns The relay.
     */
    function* () {
      // Open items of runs that go on, which the relay before this one left.
      const carried = new Map(session.watch?.reread)
      session.watch?.reread.clear()
      return {
        session,
        emit,
        relay: yield* Ref.make(emptyRelay),
        held: yield* Ref.make(NOTHING_HELD),
        run: yield* Ref.make<string | undefined>(undefined),
        sending: yield* Ref.make(false),
        sent: yield* Deferred.make<void>(),
        desk,
        texts: new Map<string, string>(),
        adopt,
        adopted: new Set<string>(),
        thread: yield* Ref.make<Timeline['thread'] | undefined>(undefined),
        watched: new Set(carried.keys()),
        itemRuns: carried,
        met: new Set<string>(),
      }
    },
  )
}

/**
 * Keeps the open items of the runs started in T3 that go on after a relay,
 * such as a command still running, so the next relay reads them again by id
 * and shows how they end.
 *
 * @example
 * ```ts
 * import type { Watch } from './foreign.js'
 * import { keepOpenItems, type Turn } from './turn.js'
 *
 * const keep = (turn: Turn, watch: Watch) => keepOpenItems(turn, watch)
 * ```
 * @param turn - The relay that ends.
 * @param watch - What the session knows of its thread.
 */
export function keepOpenItems(turn: Turn, watch: Watch): void {
  for (const itemId of turn.watched) {
    const runId = turn.itemRuns.get(itemId)
    if (runId !== undefined && watch.continuing.has(runId)) watch.reread.set(itemId, runId)
  }
}

/**
 * How a turn ended, before its tool steps are closed and the prompt answered.
 *
 * @example
 * ```ts
 * import type { TurnEnd } from './turn.js'
 *
 * const end: TurnEnd = { close: 'completed', sentence: undefined }
 * ```
 */
export interface TurnEnd {
  /** The status that closes tool steps still open. */
  readonly close: 'completed' | 'failed'
  /** A last sentence for the worker, if the turn needs one. */
  readonly sentence: string | undefined
}

/**
 * Sends updates through the holder, which keeps back the reply while a quote
 * waits to go in front of it.
 *
 * @param turn - The relay in progress.
 * @param updates - The updates, in order.
 * @returns An effect that completes once whatever goes out now is sent.
 */
function send(turn: Turn, updates: ReadonlyArray<SessionUpdate>): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Passes each update through the holder.
     *
     * @returns Nothing.
     */
    function* () {
      for (const update of updates) {
        const step = holdUpdate(yield* Ref.get(turn.held), update)
        yield* Ref.set(turn.held, step.held)
        for (const out of step.updates) yield* turn.emit(out)
      }
    },
  )
}

/**
 * Sends the reply held back, with the quotes in front of it, before the
 * relay ends.
 *
 * @example
 * ```ts
 * import { flushHeld, type Turn } from './turn.js'
 *
 * const finish = (turn: Turn) => flushHeld(turn)
 * ```
 * @param turn - The relay in progress.
 * @returns An effect that completes once it is sent.
 */
export function flushHeld(turn: Turn): Effect.Effect<void> {
  return Effect.uninterruptible(Effect.gen(
    /**
     * Releases the holder.
     *
     * @returns Nothing.
     */
    function* () {
      const step = releaseHeld(yield* Ref.get(turn.held), 't3-linear-' + randomUUID())
      yield* Ref.set(turn.held, step.held)
      for (const update of step.updates) yield* turn.emit(update)
    },
  ))
}

/**
 * Relays one item and sends its updates, as one step that an interruption
 * does not split.
 *
 * @param turn - The relay in progress.
 * @param item - The item, with its whole text.
 * @returns An effect that completes once the updates are sent.
 */
function relayOne(turn: Turn, item: TimelineItem): Effect.Effect<void> {
  return Effect.uninterruptible(Effect.gen(
    /**
     * Advances the relay state and sends the updates.
     *
     * @returns Nothing.
     */
    function* () {
      const step = relayItem(yield* Ref.get(turn.relay), item)
      yield* Ref.set(turn.relay, step.state)
      yield* send(turn, step.updates)
    },
  ))
}

/**
 * Closes the tool steps still open, so the worker sees each one end before
 * the relay ends.
 *
 * @example
 * ```ts
 * import { closeTools, type Turn } from './turn.js'
 *
 * const close = (turn: Turn) => closeTools(turn, 'failed')
 * ```
 * @param turn - The relay in progress.
 * @param status - The status to close them with.
 * @returns An effect that completes once the updates are sent.
 */
export function closeTools(turn: Turn, status: 'completed' | 'failed'): Effect.Effect<void> {
  return Effect.uninterruptible(Effect.gen(
    /**
     * Closes the open steps.
     *
     * @returns Nothing.
     */
    function* () {
      const step = closeOpenTools(yield* Ref.get(turn.relay), status)
      yield* Ref.set(turn.relay, step.state)
      yield* send(turn, step.updates)
    },
  ))
}

/**
 * Sends one sentence from the bridge, joined to the reply when there is one,
 * else as a message of its own.
 *
 * @example
 * ```ts
 * import { say, type Turn } from './turn.js'
 *
 * const tell = (turn: Turn) => say(turn, 'The run stopped.')
 * ```
 * @param turn - The relay in progress.
 * @param text - The sentence.
 * @returns An effect that completes once it is sent.
 */
export function say(turn: Turn, text: string): Effect.Effect<void> {
  return Effect.uninterruptible(Effect.gen(
    /**
     * Adds the sentence to the relay state and sends it.
     *
     * @returns Nothing.
     */
    function* () {
      const step = sentence(yield* Ref.get(turn.relay), 't3-linear-' + randomUUID(), text)
      yield* Ref.set(turn.relay, step.state)
      yield* send(turn, step.updates)
    },
  ))
}

/**
 * Ends a sentence with a full stop when it has no closing mark.
 *
 * @example
 * ```ts
 * import { sentenceOf } from './turn.js'
 *
 * sentenceOf('It failed') // => 'It failed.'
 * ```
 * @param text - Words that may lack a closing mark.
 * @returns The words, ending with a full stop, question mark or exclamation mark.
 */
export function sentenceOf(text: string): string {
  const trimmed = text.trim()
  return /[.!?]$/.test(trimmed) ? trimmed : trimmed + '.'
}

/**
 * Reads the rest of an item whose text T3 cut, so that it is relayed whole.
 * T3 only ever adds to a growing message, so when the text read before still
 * starts the same way, the read goes on from where the last one ended rather
 * than from the cut. The offsets count the raw text, before any status marker
 * is stripped.
 *
 * @param turn - The relay in progress.
 * @param item - The cut item.
 * @returns The item with its whole text.
 */
function wholeItem(turn: Turn, item: TimelineItem): Effect.Effect<TimelineItem, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Follows the text offsets until the text is complete.
     *
     * @returns The whole item.
     */
    function* () {
      let text = item.text ?? ''
      let offset = item.textTruncated === true ? item.nextTextOffset ?? null : null
      const known = turn.texts.get(item.itemId)
      if (offset !== null && known !== undefined && known.length > text.length && known.startsWith(text)) {
        text = known
        offset = known.length
      }
      for (let reads = 0; offset !== null && reads < MAX_TEXT_READS; reads += 1) {
        const page = yield* linkCall(turn.session.link, readItemText(turn.session.threadId, item.itemId, offset))
        const piece = page.items.find(
          /**
           * Picks the item asked for.
           *
           * @param candidate - An item of the page.
           * @returns True for the item asked for.
           */
          (candidate) => candidate.itemId === item.itemId,
        )
        if (piece === undefined) break
        text += piece.text ?? ''
        offset = piece.textTruncated === true ? piece.nextTextOffset ?? null : null
      }
      turn.texts.set(item.itemId, text)
      return { ...item, text, textTruncated: false, nextTextOffset: null }
    },
  )
}

/**
 * Where a relay pass ended: the next cursor and the thread as T3 last
 * described it.
 *
 * @example
 * ```ts
 * import type { PassEnd } from './turn.js'
 *
 * const end: PassEnd = { cursor: 4, thread: { threadId: 't1', title: 'Fix', status: 'running', itemCount: 6 } }
 * ```
 */
export interface PassEnd {
  /** The position the next pass starts after. */
  readonly cursor: number
  /** The thread, from the last page read. */
  readonly thread: Timeline['thread']
}

/**
 * Tells whether an item belongs to one of the relayed runs.
 *
 * @param item - The activity item.
 * @param runs - The runs being relayed.
 * @returns True for an item of a relayed run.
 */
function ofRuns(item: TimelineItem, runs: ReadonlySet<string>): boolean {
  return item.runId !== undefined && item.runId !== null && runs.has(item.runId)
}

/**
 * Sends the quotes waiting for a reply now, in front of the message held
 * since, because a new message to the thread starts another exchange: the
 * quotes must not end up in front of the reply to that one.
 *
 * @param turn - The relay in progress.
 * @returns An effect that completes once they are sent.
 */
function releaseQuotes(turn: Turn): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Releases the holder when it holds quotes.
     *
     * @returns Nothing.
     */
    function* () {
      if ((yield* Ref.get(turn.held)).quotes.length > 0) yield* flushHeld(turn)
    },
  )
}

/**
 * Takes note of an item before it is relayed, when the session watches its
 * thread: a Linear prompt's turn takes on a run started in T3 at its first
 * message, and every relay quotes a message from T3 in a run it follows,
 * once. A message that answers a question is left to the turn that asked it,
 * and a message this process sent is never quoted. Each new message to the
 * thread first sends the quotes still waiting, with the reply to them.
 *
 * @param turn - The relay in progress.
 * @param watch - What the session knows of the thread.
 * @param item - The item as T3 last read it.
 * @param runs - The runs being relayed, which a run taken on joins.
 * @returns An effect that completes at once.
 */
function meet(turn: Turn, watch: Watch, item: TimelineItem, runs: Set<string>): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Takes on a new run and quotes its messages.
     *
     * @returns Nothing.
     */
    function* () {
      const runId = item.runId ?? null
      if (runId === null) return
      if (turn.adopt && startsNewRun(item, watch.known) && !runs.has(runId) && !isAnswer(item)) {
        runs.add(runId)
        watch.known.add(runId)
        watch.foreign.add(runId)
        turn.adopted.add(runId)
      }
      if (!runs.has(runId)) return
      if (item.type === 'user_message' && !turn.met.has(item.itemId)) {
        turn.met.add(item.itemId)
        yield* releaseQuotes(turn)
      }
      if (watch.quoted.has(item.itemId) || (typeof item.messageId === 'string' && watch.mine.has(item.messageId))) return
      const quote = quoteFor(item, watch.foreign.has(runId))
      if (quote === undefined) return
      watch.quoted.add(item.itemId)
      yield* Ref.update(
        turn.held,
        /**
         * Adds the quote.
         *
         * @param held - The holder's state.
         * @returns The state with the quote.
         */
        (held) => holdQuote(held, quote),
      )
    },
  )
}

/**
 * Relays one item read from T3, reading the rest of its text first when the
 * relay needs it whole. An open item that does not hold the cursor back, such
 * as a to-do list or a long command, is kept in `watched`, to be read again
 * by its id.
 *
 * @param turn - The relay in progress.
 * @param item - The item as T3 last read it.
 * @param watched - The open items of the relayed runs read again by id.
 * @returns An effect that completes once the item is relayed.
 */
function relayRead(turn: Turn, item: TimelineItem, watched: Set<string>): Effect.Effect<void, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Completes the text when needed and relays the item.
     *
     * @returns Nothing.
     */
    function* () {
      if (isFinished(item)) watched.delete(item.itemId)
      else if (readAgainById(item)) {
        watched.add(item.itemId)
        if (typeof item.runId === 'string') turn.itemRuns.set(item.itemId, item.runId)
      }
      yield* relayOne(turn, needsWholeText(yield* Ref.get(turn.relay), item) ? yield* wholeItem(turn, item) : item)
    },
  )
}

/**
 * Reads the activity after the cursor, page by page, and relays the items of
 * the tracked runs; then reads again, by id, each watched item the pages
 * passed over. When the session watches its thread, the message that starts
 * a run nobody knows holds the cursor, unless the relay takes the run on,
 * and the cursor is shared with the watcher.
 *
 * @example
 * ```ts
 * import { relayPass, type Turn } from './turn.js'
 *
 * const pass = (turn: Turn) => relayPass(turn, -1, new Set(['r1']), new Set())
 * ```
 * @param turn - The relay in progress.
 * @param cursor - The position the read starts after.
 * @param runs - The runs being relayed; a run the relay takes on is added.
 * @param watched - The open items of the relayed runs read again by id.
 * @returns The next cursor and the thread.
 */
export function relayPass(turn: Turn, cursor: number, runs: Set<string>, watched: Set<string>): Effect.Effect<PassEnd, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Reads the pages and relays each item of a tracked run.
     *
     * @returns The next cursor and the thread.
     */
    function* () {
      const watch = turn.session.watch
      const seen: Array<TimelineItem> = []
      let from = cursor
      let thread: Timeline['thread'] | undefined
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const timeline = yield* linkCall(turn.session.link, readActivity(turn.session.threadId, from))
        thread = timeline.thread
        for (const item of timeline.items) {
          seen.push(item)
          if (watch !== undefined) yield* meet(turn, watch, item, runs)
          if (ofRuns(item, runs)) yield* relayRead(turn, item, watched)
        }
        const last = timeline.items.at(-1)
        if (timeline.hasMore !== true || last === undefined) break
        const next = timeline.nextPosition ?? last.position
        if (next <= from) break
        from = next
      }
      const read = new Set(seen.map(
        /**
         * Takes an item's id.
         *
         * @param item - An item read.
         * @returns Its id.
         */
        (item) => item.itemId,
      ))
      for (const itemId of [...watched]) {
        if (read.has(itemId)) continue
        const again = yield* linkCall(turn.session.link, readItemText(turn.session.threadId, itemId, 0))
        thread = again.thread
        const item = again.items.find(
          /**
           * Picks the item asked for.
           *
           * @param candidate - An item of the page.
           * @returns True for the item asked for.
           */
          (candidate) => candidate.itemId === itemId,
        )
        if (item === undefined) watched.delete(itemId)
        else yield* relayRead(turn, item, watched)
      }
      // A pass always reads at least one page, so the thread is known.
      const known = thread as Timeline['thread']
      yield* Ref.set(turn.thread, known)
      const next = advanceCursor(cursor, seen, runs, watch?.known)
      if (watch !== undefined) yield* Ref.set(watch.cursor, next)
      return { cursor: next, thread: known }
    },
  )
}

/**
 * Describes how a finished run ended.
 *
 * @example
 * ```ts
 * import { runEnd } from './turn.js'
 *
 * runEnd('failed', ['Out of tokens']) // => { close: 'failed', sentence: 'The T3 run failed: Out of tokens.' }
 * ```
 * @param status - The run's final status.
 * @param errors - The text of the run's error items.
 * @returns How the turn ends.
 */
export function runEnd(status: string, errors: ReadonlyArray<string>): TurnEnd {
  if (status === 'completed' || status === 'idle') return { close: 'completed', sentence: undefined }
  if (status === 'failed') {
    const reason = errors.at(-1)
    return { close: 'failed', sentence: reason === undefined ? 'The T3 run failed without giving a reason.' : 'The T3 run failed: ' + sentenceOf(reason) }
  }
  return { close: 'failed', sentence: 'The T3 run was stopped in T3 Code before it finished.' }
}

/**
 * Tells whether a run is blocked on something only T3 can give: the run waits
 * for an approval or an answer, or it has not started and the thread's
 * current run waits for one, so it would sit in the queue until someone
 * answers in T3.
 *
 * @example
 * ```ts
 * import { blockedBy } from './turn.js'
 *
 * blockedBy('waiting', { threadId: 't1', title: 'Fix', status: 'waiting', itemCount: 3 }) // => 'waiting'
 * ```
 * @param status - The relayed run's status from the last wait.
 * @param thread - The thread as last read.
 * @returns Why the run is blocked, or undefined when it is not.
 */
export function blockedBy(status: string, thread: Timeline['thread']): 'waiting' | 'queued' | undefined {
  if (status === 'waiting') return 'waiting'
  const threadWaits = thread.status === 'waiting' || (thread.pendingRequestCount ?? 0) > 0
  return NOT_STARTED.has(status) && threadWaits ? 'queued' : undefined
}
