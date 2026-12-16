/**
 * @file src/acp/foreign.ts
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

import { Deferred, Duration, Effect, Either, Exit, Option, Ref, Scope } from 'effect'
import { watchInterval } from '../environment.js'
import type { McpCallFailed } from '../errors.js'
import { linkCall, STOPPED_ANSWERING } from '../reconnect.js'
import type { T3Client } from '../t3-client.js'
import { readActivity, readThread, TERMINAL_RUN_STATUSES, type Timeline, waitForRun } from '../threads.js'
import { advanceCursor } from './relay.js'
import type { Emit, ThreadSession } from './session.js'
import { blockedBy, closeTools, flushHeld, keepOpenItems, makeTurn, relayPass, runEnd, say, sentenceOf, type Turn, type TurnEnd, WAIT_MS, WAITING_POLLS, withLink } from './turn.js'
import { backgroundOf, closeRunCall, NO_BACKGROUND, openRunCall, runCallId, runCallStatus, startsNewRun, waitCallId } from './watch.js'

// Between Linear prompts a session watches its T3 thread. A run that starts
// there without a Linear prompt, such as a message typed in T3 Code, is
// shown in Linear as a turn of its own: a tool call that holds the worker's
// turn open while the run goes, the run's activity as for a prompt, and the
// quoted message in front of the reply. Prompts and the watcher take the
// session lock in turn and share one read position, so nothing is shown
// twice or skipped. A run that waits in T3 for an approval or an answer is
// reported as background work meanwhile, so the worker keeps the session
// until the rest of the run is shown. After any Stop in Linear the session
// is muted, showing nothing until the next Linear prompt, because the worker
// cancels whatever it is sent until then.

/**
 * How long the watcher waits after relaying a run before it looks for the
 * next one: the worker ends the turn 1.5 seconds after the last update, and
 * a run relayed before that would join the turn and push the reply out.
 */
const SETTLE_GAP = Duration.seconds(2)

/** The sentence for a run started in T3 that waits for an approval or an answer only T3 can give. */
const WAITING_SENTENCE = 'T3 Code is waiting for an approval or an answer in the T3 thread; answer it in T3 Code, and the rest of the run shows here.'

/**
 * What a session knows of its thread for watching it: where the relay has
 * read to, which runs are its own or already shown, and whether a Stop in
 * Linear muted it.
 *
 * @example
 * ```ts
 * import type { Watch } from './foreign.js'
 *
 * const knows = (watch: Watch, runId: string) => watch.known.has(runId)
 * ```
 */
export interface Watch {
  /** How long the watcher waits between looks at a quiet thread. */
  readonly idle: Duration.Duration
  /** The position the next read starts after, shared by prompts and the watcher. */
  readonly cursor: Ref.Ref<number>
  /** Runs that are not new: this process's own, those already relayed, and those there when the session opened. */
  readonly known: Set<string>
  /** Runs this process's messages started, the only ones a Stop in Linear interrupts. */
  readonly own: Set<string>
  /** The ids of the messages this process sent, which are never quoted. */
  readonly mine: Set<string>
  /** Runs started outside Linear, whose messages are quoted. */
  readonly foreign: Set<string>
  /** Runs started outside Linear that were shown in part and are not over, which the next relay goes on with. */
  readonly continuing: Set<string>
  /** The items already quoted. */
  readonly quoted: Set<string>
  /** How many stretches of each run started outside Linear were shown, for their tool call ids. */
  readonly stretches: Map<string, number>
  /** The open items of runs that go on, with their runs, which the next relay reads again by id. */
  readonly reread: Map<string, string>
  /** The background entry reported to the worker, if any. */
  readonly reported: Ref.Ref<string | undefined>
  /** Whether a Stop in Linear muted the session until the next prompt. */
  readonly muted: Ref.Ref<boolean>
  /** Whether the next prompt starts at the thread's end, past what happened while muted. */
  readonly resync: Ref.Ref<boolean>
  /** The stop signal of the run started outside Linear being relayed, if any. */
  readonly relaying: Ref.Ref<Deferred.Deferred<void> | undefined>
  /** Sends one update for the session, once the agent starts watching. */
  readonly emit: Ref.Ref<Emit | undefined>
}

/**
 * Makes what a session knows of its thread for watching it, unless
 * `T3_LINEAR_WATCH_SECONDS` turns watching off.
 *
 * @example
 * ```ts
 * import { makeWatch } from './foreign.js'
 *
 * const watch = makeWatch(-1, [])
 * ```
 * @param start - The position the first read starts after: the thread's end when the session opened.
 * @param runs - The runs already on the thread, which are not shown.
 * @returns The watch state, or undefined when watching is off.
 */
export function makeWatch(start: number, runs: ReadonlyArray<string>): Effect.Effect<Watch | undefined> {
  return Effect.gen(
    /**
     * Reads the interval and creates the references.
     *
     * @returns The watch state.
     */
    function* () {
      const idle = yield* watchInterval
      if (Option.isNone(idle)) return undefined
      return {
        idle: idle.value,
        cursor: yield* Ref.make(start),
        known: new Set(runs),
        own: new Set<string>(),
        mine: new Set<string>(),
        foreign: new Set<string>(),
        continuing: new Set<string>(),
        quoted: new Set<string>(),
        stretches: new Map<string, number>(),
        reread: new Map<string, string>(),
        reported: yield* Ref.make<string | undefined>(undefined),
        muted: yield* Ref.make(false),
        resync: yield* Ref.make(false),
        relaying: yield* Ref.make<Deferred.Deferred<void> | undefined>(undefined),
        emit: yield* Ref.make<Emit | undefined>(undefined),
      }
    },
  )
}

/**
 * Tells the worker that no background work is left, when a run that waits
 * in T3 was reported.
 *
 * @example
 * ```ts
 * import { clearReport, type Watch } from './foreign.js'
 *
 * const clear = (watch: Watch) => clearReport(watch)
 * ```
 * @param watch - What the session knows of its thread.
 * @returns An effect that completes once the update is sent.
 */
export function clearReport(watch: Watch): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Clears the report and sends the empty list.
     *
     * @returns Nothing.
     */
    function* () {
      if ((yield* Ref.getAndSet(watch.reported, undefined)) === undefined) return
      const emit = yield* Ref.get(watch.emit)
      if (emit !== undefined) yield* emit(NO_BACKGROUND)
    },
  )
}

/**
 * Reports a run started in T3 that waits there as background work, unless
 * it is reported already.
 *
 * @param watch - What the session knows of its thread.
 * @param emit - Sends one update to the worker.
 * @param runId - The run that waits.
 * @param title - The thread's title.
 * @returns An effect that completes once any update is sent.
 */
function reportWaiting(watch: Watch, emit: Emit, runId: string, title: string): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Sends the entry when it is new.
     *
     * @returns Nothing.
     */
    function* () {
      const entry = waitCallId(runId)
      if ((yield* Ref.getAndSet(watch.reported, entry)) !== entry) yield* emit(backgroundOf(entry, title))
    },
  )
}

/**
 * Mutes a session after a Stop in Linear and stops the relay of a run
 * started outside Linear, which closes its tool call as cancelled. The run
 * itself goes on in T3. A Stop while muted, with no prompt to stop, is
 * ignored.
 *
 * @example
 * ```ts
 * import { muteForStop, type Watch } from './foreign.js'
 *
 * const stop = (watch: Watch) => muteForStop(watch, false)
 * ```
 * @param watch - What the session knows of its thread.
 * @param prompting - Whether a Linear prompt is in progress or waiting.
 * @returns An effect that completes at once.
 */
export function muteForStop(watch: Watch, prompting: boolean): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Sets the mute and signals the relay.
     *
     * @returns Nothing.
     */
    function* () {
      if (!prompting && (yield* Ref.get(watch.muted))) return
      yield* Ref.set(watch.muted, true)
      const relaying = yield* Ref.get(watch.relaying)
      if (relaying !== undefined) yield* Deferred.succeed(relaying, undefined)
      yield* clearReport(watch)
    },
  )
}

/**
 * Answers the worker's request to stop the background work this session
 * reported, a run started in T3 that waits there: the session is muted, as
 * for a Stop in Linear, and the worker is told that no background work is
 * left, while the run goes on in T3. A relay still going stops too. A
 * request that arrives once a Linear prompt waits is late: the report was
 * already cleared, and the prompt is left alone.
 *
 * @example
 * ```ts
 * import { stopBackground, type Watch } from './foreign.js'
 *
 * const stop = (watch: Watch) => stopBackground(watch, false)
 * ```
 * @param watch - What the session knows of its thread.
 * @param prompting - Whether a Linear prompt is in progress or waiting.
 * @returns An effect that completes once any update is sent.
 */
export function stopBackground(watch: Watch, prompting: boolean): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Mutes, then stops the relay or clears the report.
     *
     * @returns Nothing.
     */
    function* () {
      if (prompting) return
      yield* Ref.set(watch.muted, true)
      const relaying = yield* Ref.get(watch.relaying)
      if (relaying !== undefined) yield* Deferred.succeed(relaying, undefined)
      yield* Ref.set(watch.reported, undefined)
      const emit = yield* Ref.get(watch.emit)
      if (emit !== undefined) yield* emit(NO_BACKGROUND)
    },
  )
}

/**
 * Lets the next prompt carry on after a Stop: unmutes the session, and makes
 * the prompt start at the thread's end so that what happened while it was
 * muted is not shown.
 *
 * @example
 * ```ts
 * import { unmute, type Watch } from './foreign.js'
 *
 * const next = (watch: Watch) => unmute(watch)
 * ```
 * @param watch - What the session knows of its thread.
 * @returns An effect that completes at once.
 */
export function unmute(watch: Watch): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Clears the mute and asks for a fresh start.
     *
     * @returns Nothing.
     */
    function* () {
      if (yield* Ref.getAndSet(watch.muted, false)) yield* Ref.set(watch.resync, true)
    },
  )
}

/**
 * Moves the read position to the thread's end once after a Stop muted the
 * session, so that what happened meanwhile is not shown; the runs then on
 * the thread are not shown either. Nothing changes when no Stop asked for
 * it.
 *
 * @example
 * ```ts
 * import { resyncTo, type Watch } from './foreign.js'
 * import type { Timeline } from '../threads.js'
 *
 * const skip = (watch: Watch, thread: Timeline['thread']) => resyncTo(watch, thread)
 * ```
 * @param watch - What the session knows of its thread.
 * @param thread - The thread as just read.
 * @returns An effect that completes at once.
 */
export function resyncTo(watch: Watch, thread: Timeline['thread']): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Moves past the thread's items when asked to.
     *
     * @returns Nothing.
     */
    function* () {
      if (!(yield* Ref.getAndSet(watch.resync, false))) return
      yield* Ref.set(watch.cursor, thread.itemCount - 1)
      for (const runId of [thread.latestRunId, thread.activeRunId]) if (runId !== undefined && runId !== null) watch.known.add(runId)
      watch.continuing.clear()
      watch.reread.clear()
    },
  )
}

/**
 * Reads the thread and moves the read position to its end when a Stop muted
 * the session, so the prompt after it does not show what happened
 * meanwhile. A failed read leaves the move to the next read of the thread,
 * by the prompt or by the watcher.
 *
 * @example
 * ```ts
 * import { skipMuted, type Watch } from './foreign.js'
 * import type { ThreadSession } from './session.js'
 *
 * const skip = (session: ThreadSession, watch: Watch) => skipMuted(session, watch)
 * ```
 * @param session - The open thread session.
 * @param watch - What the session knows of its thread.
 * @returns An effect that completes once the position is moved, or left.
 */
export function skipMuted(session: ThreadSession, watch: Watch): Effect.Effect<void, never, T3Client> {
  return Effect.gen(
    /**
     * Reads the thread and moves past its items.
     *
     * @returns Nothing.
     */
    function* () {
      if (!(yield* Ref.get(watch.resync))) return
      const read = yield* Effect.either(linkCall(session.link, readThread(session.threadId)))
      if (Either.isRight(read)) yield* resyncTo(watch, read.right.thread)
    },
  )
}

/** A run started outside Linear for the watcher to show, with the thread title for its background entry. */
interface Found {
  /** The run. */
  readonly runId: string
  /** The thread's title. */
  readonly title: string
}

/**
 * Tells whether a run is held up by something only T3 can give.
 *
 * @param thread - The thread as last read.
 * @param runId - The run started in T3 being shown.
 * @returns True when the run is the thread's current one and it waits.
 */
function heldUp(thread: Timeline['thread'], runId: string): boolean {
  return thread.activeRunId === runId && (thread.status === 'waiting' || (thread.pendingRequestCount ?? 0) > 0)
}

/**
 * Looks for a run to show: first one shown in part that is no longer held up
 * in T3, then the first message after the read position that starts a run
 * nobody knows. When there is none, the position moves past what was read,
 * unless a run shown in part may still have items there. A run shown in part
 * that still waits in T3 is reported as background work, when the worker
 * takes that, and the report is cleared once none waits.
 *
 * @param session - The open thread session.
 * @param watch - What the session knows of its thread.
 * @param emit - Sends one update to the worker.
 * @param background - Whether the worker takes background work reports.
 * @returns The run, or undefined.
 */
function findRun(session: ThreadSession, watch: Watch, emit: Emit, background: boolean): Effect.Effect<Found | undefined, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Reads the thread, then one page of activity when there is more.
     *
     * @returns The run, or undefined.
     */
    function* () {
      const { thread } = yield* linkCall(session.link, readThread(session.threadId))
      yield* resyncTo(watch, thread)
      for (const runId of watch.continuing) if (!heldUp(thread, runId)) return { runId, title: thread.title }
      const waiting = [...watch.continuing].at(0)
      if (waiting !== undefined && background) yield* reportWaiting(watch, emit, waiting, thread.title)
      else yield* clearReport(watch)
      const cursor = yield* Ref.get(watch.cursor)
      if (thread.itemCount - 1 <= cursor) return undefined
      const page = yield* linkCall(session.link, readActivity(session.threadId, cursor))
      for (const item of page.items) if (startsNewRun(item, watch.known) && item.runId) return { runId: item.runId, title: page.thread.title }
      if (watch.continuing.size === 0) yield* Ref.set(watch.cursor, advanceCursor(cursor, page.items, new Set(), watch.known))
      return undefined
    },
  )
}

/** How the relay of a run started outside Linear ended, with the status its tool call closes with. */
interface RunShown extends TurnEnd {
  /** The status the run's tool call closes with. */
  readonly call: 'completed' | 'failed' | 'cancelled'
  /** The run that waits in T3 and goes on later, when the relay stopped for that. */
  readonly waiting?: string
}

/**
 * Relays a run started outside Linear until it ends, or until it keeps
 * waiting for an answer only T3 can give, when the rest is shown later: its
 * open steps then close as failed, as a Linear prompt's do, and are read
 * again by the next relay. No question is put to the worker: it does not
 * show one outside a Linear prompt. A restarted run is followed under its
 * new id.
 *
 * @param turn - The relay.
 * @param watch - What the session knows of its thread.
 * @param runId - The run started in T3, as first found.
 * @returns How the relay ends.
 */
function followForeign(turn: Turn, watch: Watch, runId: string): Effect.Effect<RunShown, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Alternates reads and waits until the run is over or held up.
     *
     * @returns How the relay ends.
     */
    function* () {
      const { session } = turn
      const runs = new Set([runId, ...watch.continuing])
      const watched = turn.watched
      let current = runId
      let blocked = 0
      for (;;) {
        const pass = yield* relayPass(turn, yield* Ref.get(watch.cursor), runs, watched)
        const waited = yield* linkCall(session.link, waitForRun(session.threadId, current, WAIT_MS))
        if (waited.runId !== null && waited.runId !== current) {
          current = waited.runId
          runs.add(current)
          watch.known.add(current)
          watch.foreign.add(current)
        }
        const over = TERMINAL_RUN_STATUSES.has(waited.status) || waited.status === 'idle'
        const reason = over ? undefined : blockedBy(waited.status, pass.thread)
        blocked = reason === undefined ? 0 : blocked + 1
        if (!over && blocked < WAITING_POLLS) continue
        const last = yield* relayPass(turn, yield* Ref.get(watch.cursor), runs, watched)
        if (over) return { ...runEnd(waited.status, (yield* Ref.get(turn.relay)).errors), call: runCallStatus(waited.status) }
        watch.continuing.add(current)
        keepOpenItems(turn, watch)
        return { close: 'failed', sentence: withLink(WAITING_SENTENCE, last.thread), call: 'completed', waiting: current }
      }
    },
  )
}

/**
 * Ends the relay of a run started outside Linear: closes its tool steps,
 * sends any last sentence and the held reply with its quote, and closes the
 * run's tool call.
 *
 * @param turn - The relay.
 * @param callId - The run's tool call id.
 * @param shown - How the relay ended.
 * @returns An effect that completes once every update is sent.
 */
function closeRun(turn: Turn, callId: string, shown: RunShown): Effect.Effect<void> {
  return Effect.uninterruptible(Effect.gen(
    /**
     * Sends the closing updates in order.
     *
     * @returns Nothing.
     */
    function* () {
      yield* closeTools(turn, shown.close)
      if (shown.sentence !== undefined) yield* say(turn, shown.sentence)
      yield* flushHeld(turn)
      yield* turn.emit(closeRunCall(callId, shown.call))
    },
  ))
}

/**
 * Shows one stretch of a run started outside Linear as a turn of its own:
 * opens the run's tool call, which holds the worker's turn open, relays the
 * run and closes it all. A run that stops to wait in T3 is then reported as
 * background work, when the worker takes that. A Stop in Linear ends the
 * stretch with the open tool steps failed, the tool call cancelled and
 * nothing more; the run goes on in T3. T3 stopping to answer, or the session
 * closing, still closes the tool call. A Stop that came while the run was
 * being found leaves the stretch unshown.
 *
 * @param session - The open thread session.
 * @param watch - What the session knows of its thread.
 * @param emit - Sends one update to the worker.
 * @param background - Whether the worker takes background work reports.
 * @param found - The run started in T3, with the thread's title.
 * @returns An effect that completes once the stretch is closed.
 */
function showRun(session: ThreadSession, watch: Watch, emit: Emit, background: boolean, found: Found): Effect.Effect<void, never, T3Client> {
  return Effect.gen(
    /**
     * Opens, relays and closes the stretch.
     *
     * @returns Nothing.
     */
    function* () {
      const stop = yield* Deferred.make<void>()
      yield* Ref.set(watch.relaying, stop)
      // A Stop while the run was being found had no relay to stop yet.
      if (yield* Ref.get(watch.muted)) return
      const { runId } = found
      const stretch = (watch.stretches.get(runId) ?? 0) + 1
      watch.stretches.set(runId, stretch)
      watch.known.add(runId)
      watch.foreign.add(runId)
      const callId = runCallId(runId, stretch)
      const turn = yield* makeTurn(session, emit, undefined, false)
      watch.continuing.delete(runId)
      const failed = (
        /**
         * Describes a relay that failed.
         *
         * @param sentence - The sentence that says why.
         * @returns How the relay ends.
         */
        (sentence: string): RunShown => ({ close: 'failed', sentence, call: 'failed' })
      )
      const shown = Effect.gen(
        /**
         * Relays the stretch against the stop signal.
         *
         * @returns Nothing.
         */
        function* () {
          // The open tool call holds the worker's turn, so no background work is reported meanwhile.
          yield* clearReport(watch)
          yield* emit(openRunCall(callId))
          const ended = yield* Effect.raceFirst(Effect.map(Effect.either(followForeign(turn, watch, runId)), Option.some), Effect.as(Deferred.await(stop), Option.none()))
          if (Option.isNone(ended)) {
            // Status-only closes: the worker settles the turn only once no tool call is open.
            yield* closeTools(turn, 'failed')
            yield* emit(closeRunCall(callId, 'cancelled'))
            return
          }
          if (Either.isLeft(ended.value)) {
            const error = ended.value.left
            return yield* closeRun(turn, callId, failed(error.code === STOPPED_ANSWERING ? error.message : 'T3 Code could not show the rest of this run. ' + sentenceOf(error.message)))
          }
          const result = ended.value.right
          yield* closeRun(turn, callId, result)
          if (result.waiting !== undefined && background && (yield* quiet(session, watch))) yield* reportWaiting(watch, emit, result.waiting, found.title)
        },
      )
      yield* shown.pipe(Effect.onExit(
        /**
         * Closes the stretch when the relay did not finish, as when the
         * session closes mid-run.
         *
         * @param exit - How the relay ended.
         * @returns An effect that sends the closing updates.
         */
        (exit) => Exit.isSuccess(exit) ? Effect.void : closeRun(turn, callId, failed('The relay of this T3 run stopped; the run may still be going in T3.')),
      ))
    },
  ).pipe(Effect.ensuring(Ref.set(watch.relaying, undefined)))
}

/**
 * Tells whether the watcher may look at the thread now: the session is not
 * muted, and no Linear prompt is in progress or waiting.
 *
 * @param session - The open thread session.
 * @param watch - What the session knows of its thread.
 * @returns True when the watcher may look.
 */
function quiet(session: ThreadSession, watch: Watch): Effect.Effect<boolean> {
  return Effect.gen(
    /**
     * Reads the mute and the prompts.
     *
     * @returns Whether the thread may be looked at.
     */
    function* () {
      return !(yield* Ref.get(watch.muted)) && (yield* Ref.get(session.cancels)).length === 0
    },
  )
}

/**
 * Looks at the thread once and shows a run started outside Linear, if there
 * is one, holding the session lock so a prompt waits for it. A failure, such
 * as T3 not answering, is let go: the watcher looks again later.
 *
 * @param session - The open thread session.
 * @param watch - What the session knows of its thread.
 * @param emit - Sends one update to the worker.
 * @param background - Whether the worker takes background work reports.
 * @returns Whether a run was shown.
 */
function lookOnce(session: ThreadSession, watch: Watch, emit: Emit, background: boolean): Effect.Effect<boolean, never, T3Client> {
  return session.lock.withPermits(1)(Effect.gen(
    /**
     * Finds and shows a run when the session is quiet.
     *
     * @returns Whether a run was shown.
     */
    function* () {
      if (!(yield* quiet(session, watch))) return false
      const found = yield* findRun(session, watch, emit, background)
      if (found === undefined) return false
      yield* showRun(session, watch, emit, background, found)
      return true
    },
  )).pipe(Effect.orElseSucceed(
    /**
     * Lets a failed look go.
     *
     * @returns False.
     */
    () => false,
  ))
}

/**
 * Starts watching a session's thread between Linear prompts, in a fiber of
 * the session's scope, so that closing the session or the end of input stops
 * it. A session with watching turned off is left alone.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { startWatching } from './foreign.js'
 * import type { ThreadSession } from './session.js'
 *
 * const watch = (session: ThreadSession) => startWatching(session, () => Effect.void, true)
 * ```
 * @param session - The open thread session.
 * @param emit - Sends one update for this session to the worker.
 * @param background - Whether the worker takes background work reports.
 * @returns An effect that completes once the watcher has started.
 */
export function startWatching(session: ThreadSession, emit: Emit, background: boolean): Effect.Effect<void, never, T3Client> {
  return Effect.gen(
    /**
     * Records the way out and forks the loop.
     *
     * @returns Nothing.
     */
    function* () {
      const watch = session.watch
      if (watch === undefined) return
      yield* Ref.set(watch.emit, emit)
      // A run that waits in T3 is no longer reported once the session closes.
      yield* Scope.addFinalizer(session.scope, clearReport(watch))
      const tick = Effect.gen(
        /**
         * Waits, looks, and after showing a run lets the worker end its turn.
         *
         * @returns Nothing.
         */
        function* () {
          yield* Effect.sleep(watch.idle)
          if (!(yield* quiet(session, watch))) return
          if (yield* lookOnce(session, watch, emit, background)) yield* Effect.sleep(SETTLE_GAP)
        },
      )
      yield* Effect.forkIn(Effect.forever(tick), session.scope)
    },
  )
}
