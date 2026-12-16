/**
 * @file src/acp/pending.ts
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

import { Effect, FiberMap, Ref, type Scope } from 'effect'
import type { McpCallFailed } from '../errors.js'
import { linkCall, type T3Link } from '../reconnect.js'
import type { T3Client } from '../t3-client.js'
import { listPendingRequests, readPendingRequest, respondPendingRequest } from '../threads.js'
import type { Answer } from './framing.js'
import { answersFrom, elicitationFor } from './questions.js'

// The questions a T3 run asks while a Linear prompt is in flight. Each new
// question request is read and shown to Linear's worker as one form; the
// worker's answer goes back to T3. T3 cannot decline a question over MCP, so a
// form the worker cancels leaves the question for an answer in T3. A question
// answered in T3 first is let go: the worker's form stays open until the
// prompt ends, and its late answer is ignored.

/**
 * Sends one request to Linear's worker and gives back its answer. The session
 * id is added by the agent.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import type { Ask } from './pending.js'
 *
 * const cancelAll: Ask = () => Effect.succeed({ _tag: 'result', value: { action: 'cancel' } })
 * ```
 */
export type Ask = (method: string, params: Readonly<Record<string, unknown>>) => Effect.Effect<Answer>

/**
 * Where one question request stands: shown to the worker, being answered in
 * T3, answered, left for T3 by the worker, or no longer pending.
 */
type AskState = 'open' | 'responding' | 'answered' | 'declined' | 'gone'

/**
 * The questions of one prompt: what each request is doing, the fibers that
 * wait for the worker's answers, and whether an answer reached T3 since the
 * prompt last looked.
 *
 * @example
 * ```ts
 * import type { QuestionDesk } from './pending.js'
 *
 * const threadOf = (desk: QuestionDesk) => desk.threadId
 * ```
 */
export interface QuestionDesk {
  /** The session's link to T3. */
  readonly link: T3Link
  /** The T3 thread. */
  readonly threadId: string
  /** Sends a request to the worker. */
  readonly ask: Ask
  /** Each question request seen, by id. */
  readonly states: Ref.Ref<ReadonlyMap<string, AskState>>
  /** The fibers waiting for the worker's answers, by request id. */
  readonly fibers: FiberMap.FiberMap<string>
  /** Set when an answer reached T3, which may start a new run. */
  readonly answered: Ref.Ref<boolean>
}

/**
 * What the questions mean for the prompt: whether the worker still has a form
 * open, and whether the worker left a question that is still pending for an
 * answer in T3.
 *
 * @example
 * ```ts
 * import type { DeskCheck } from './pending.js'
 *
 * const check: DeskCheck = { waitingOnWorker: true, declined: false }
 * ```
 */
export interface DeskCheck {
  /** A form is open in Linear, or its answer is on its way to T3. */
  readonly waitingOnWorker: boolean
  /** The worker cancelled a form whose question is still pending. */
  readonly declined: boolean
}

/**
 * Makes the question desk of one prompt. Its fibers stop when the scope
 * closes, which is when the prompt ends.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { makeDesk, type Ask } from './pending.js'
 * import type { T3Link } from '../reconnect.js'
 *
 * const desk = (link: T3Link, ask: Ask) => Effect.scoped(makeDesk(link, 't1', ask))
 * ```
 * @param link - The session's link to T3.
 * @param threadId - The T3 thread.
 * @param ask - Sends a request to the worker.
 * @returns A desk with no request seen yet.
 */
export function makeDesk(link: T3Link, threadId: string, ask: Ask): Effect.Effect<QuestionDesk, never, Scope.Scope> {
  return Effect.gen(
    /**
     * Creates the references and the fiber map.
     *
     * @returns The desk.
     */
    function* () {
      return {
        link,
        threadId,
        ask,
        states: yield* Ref.make<ReadonlyMap<string, AskState>>(new Map()),
        fibers: yield* FiberMap.make<string>(),
        answered: yield* Ref.make(false),
      }
    },
  )
}

/**
 * Sets the state of one request.
 *
 * @param desk - The prompt's question desk.
 * @param requestId - The T3 id of the question request.
 * @param state - Its new state.
 * @returns An effect that completes at once.
 */
function setState(desk: QuestionDesk, requestId: string, state: AskState): Effect.Effect<void> {
  return Ref.update(
    desk.states,
    /**
     * Copies the map with the new state.
     *
     * @param states - The states so far.
     * @returns The states with this one set.
     */
    (states) => new Map(states).set(requestId, state),
  )
}

/**
 * Moves a request from one state to another only when it is still in the
 * first, so the prompt and the fiber waiting for the worker never both act.
 *
 * @param desk - The prompt's question desk.
 * @param requestId - The T3 id of the question request.
 * @param from - The state it must be in.
 * @param to - The state to move it to.
 * @returns True when the move happened.
 */
function moveState(desk: QuestionDesk, requestId: string, from: AskState, to: AskState): Effect.Effect<boolean> {
  return Ref.modify(
    desk.states,
    /**
     * Moves the state when it matches.
     *
     * @param states - The states so far.
     * @returns Whether it moved, and the states after.
     */
    (states): [boolean, ReadonlyMap<string, AskState>] => states.get(requestId) === from ? [true, new Map(states).set(requestId, to)] : [false, states],
  )
}

/**
 * Tells whether T3 refused an answer because the request was answered
 * already. After a broken connection the answer is sent again, and this is
 * what T3 says when the first one got through.
 *
 * @param error - Why T3 refused the answer.
 * @returns True when the request was answered already.
 */
function answeredAlready(error: McpCallFailed): boolean {
  return error.code === 'invalid_request' && error.message.includes('already answered')
}

/**
 * Asks the worker one question request and passes its answer on to T3. The
 * answer is sent without interruption once begun, and in the background when
 * the prompt ends or the session closes meanwhile, so neither waits for it
 * and it is not cut off; it is not sent when the question was answered in T3
 * first.
 *
 * @param desk - The prompt's question desk.
 * @param requestId - The request to ask.
 * @returns An effect that ends once the request is answered, left or gone.
 */
function elicit(desk: QuestionDesk, requestId: string): Effect.Effect<void, never, T3Client> {
  return Effect.gen(
    /**
     * Reads the questions, asks the worker and answers T3.
     *
     * @returns Nothing.
     */
    function* () {
      const read = yield* Effect.either(linkCall(desk.link, readPendingRequest(desk.threadId, requestId)))
      const form = read._tag === 'Right' ? elicitationFor(read.right.questions) : undefined
      if (read._tag === 'Left' || form === undefined) return yield* setState(desk, requestId, 'gone')
      const answer = yield* desk.ask('elicitation/create', { ...form })
      const answers = answer._tag === 'result' ? answersFrom(read.right.questions, answer.value) : undefined
      if (answers === undefined) return yield* moveState(desk, requestId, 'open', 'declined')
      if (!(yield* moveState(desk, requestId, 'open', 'responding'))) return
      yield* Effect.disconnect(Effect.uninterruptible(Effect.gen(
        /**
         * Sends the answers and records the outcome.
         *
         * @returns Nothing.
         */
        function* () {
          const responded = yield* Effect.either(linkCall(desk.link, respondPendingRequest(desk.threadId, requestId, answers)))
          const reached = responded._tag === 'Right' || answeredAlready(responded.left)
          yield* setState(desk, requestId, reached ? 'answered' : 'gone')
          if (reached) yield* Ref.set(desk.answered, true)
        },
      )))
    },
  )
}

/**
 * Lists the thread's pending questions and acts on them: each new request is
 * asked in its own fiber; a request whose form is still open but that T3 no
 * longer lists was answered in T3, so its fiber stops waiting.
 *
 * @example
 * ```ts
 * import { checkQuestions, type QuestionDesk } from './pending.js'
 *
 * const check = (desk: QuestionDesk) => checkQuestions(desk)
 * ```
 * @param desk - The prompt's question desk.
 * @returns What the questions mean for the prompt.
 */
export function checkQuestions(desk: QuestionDesk): Effect.Effect<DeskCheck, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Lists, starts and stops.
     *
     * @returns The check.
     */
    function* () {
      const listed = yield* linkCall(desk.link, listPendingRequests(desk.threadId))
      const pending = new Set(listed.requestIds)
      for (const [requestId, state] of yield* Ref.get(desk.states)) {
        if (state === 'open' && !pending.has(requestId) && (yield* moveState(desk, requestId, 'open', 'gone'))) yield* FiberMap.remove(desk.fibers, requestId)
      }
      for (const requestId of pending) {
        if ((yield* Ref.get(desk.states)).has(requestId)) continue
        yield* setState(desk, requestId, 'open')
        yield* FiberMap.run(desk.fibers, requestId, elicit(desk, requestId))
      }
      let waitingOnWorker = false
      let declined = false
      for (const [requestId, state] of yield* Ref.get(desk.states)) {
        if (state === 'open' || state === 'responding') waitingOnWorker = true
        if (state === 'declined' && pending.has(requestId)) declined = true
      }
      return { waitingOnWorker, declined }
    },
  )
}

/**
 * Tells whether an answer reached T3 since the last call, and clears it.
 *
 * @example
 * ```ts
 * import { takeAnswered, type QuestionDesk } from './pending.js'
 *
 * const answered = (desk: QuestionDesk) => takeAnswered(desk)
 * ```
 * @param desk - The prompt's question desk.
 * @returns True when an answer reached T3.
 */
export function takeAnswered(desk: QuestionDesk): Effect.Effect<boolean> {
  return Ref.getAndSet(desk.answered, false)
}

/**
 * Tells whether the worker still has a form open, without asking T3.
 *
 * @example
 * ```ts
 * import { hasOpenForms, type QuestionDesk } from './pending.js'
 *
 * const open = (desk: QuestionDesk) => hasOpenForms(desk)
 * ```
 * @param desk - The prompt's question desk.
 * @returns True while a form is open or its answer is being sent.
 */
export function hasOpenForms(desk: QuestionDesk): Effect.Effect<boolean> {
  return Effect.map(
    Ref.get(desk.states),
    /**
     * Looks for an open request.
     *
     * @param states - Where each request seen stands, by id.
     * @returns True when one is open.
     */
    (states) => [...states.values()].some(
      /**
       * Tells an open state.
       *
       * @param state - A request's state.
       * @returns True for open or responding.
       */
      (state) => state === 'open' || state === 'responding',
    ),
  )
}
