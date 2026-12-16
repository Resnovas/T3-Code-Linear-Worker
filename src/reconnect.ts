/**
 * @file src/reconnect.ts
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

import { Clock, Duration, Effect, ExecutionStrategy, Exit, Ref, Scope } from 'effect'
import { reconnectLimit } from './environment.js'
import { McpCallFailed, type T3Unavailable } from './errors.js'
import { CONNECTION_DROPPED, type McpConnection, SESSION_EXPIRED, UNAUTHORISED, UNREACHABLE } from './mcp.js'
import { T3Client } from './t3-client.js'
import type { ToolCall } from './threads.js'

// A session's link to T3 Code: the MCP conversation it signed in with, which
// is replaced when T3 restarts or stops accepting the token. Every sign-in
// lives in a scope of its own inside one scope the link makes at the start,
// so a replaced token is revoked at once, and every other token when the
// session closes, after the session's prompts have stopped.

/**
 * The error code of a call given up on because T3 did not come back in time.
 *
 * @example
 * ```ts
 * import { STOPPED_ANSWERING } from './reconnect.js'
 * import type { McpCallFailed } from './errors.js'
 *
 * const gaveUp = (error: McpCallFailed) => error.code === STOPPED_ANSWERING
 * ```
 */
export const STOPPED_ANSWERING = 'bridge_stopped_answering'

/**
 * The sentence for a session that could not reach T3 again in time.
 *
 * @example
 * ```ts
 * import { STOPPED_SENTENCE } from './reconnect.js'
 *
 * const reply = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: STOPPED_SENTENCE } }
 * ```
 */
export const STOPPED_SENTENCE = 'T3 Code stopped answering; the run may still be going in T3.'

/** The most times one call signs in again before its failure is given back. */
const MAX_RECONNECTS = 3

/** The first pause between sign-in attempts. */
const FIRST_DELAY_MS = 250

/** The longest pause between sign-in attempts. */
const LONGEST_DELAY_MS = 4000

/** When the link last gave up on a sign-in: which one, and at what time in milliseconds. */
interface GaveUp {
  /** The generation of the sign-in that could not be replaced. */
  readonly generation: number
  /** When the link gave up. */
  readonly at: number
}

/** One sign-in: the conversation, the scope that revokes its token, and its place in the order of sign-ins. */
interface SignedIn {
  /** The MCP conversation. */
  readonly connection: McpConnection
  /** Holds the token; closing it revokes the token. */
  readonly scope: Scope.CloseableScope
  /** Counts the sign-ins of this link, so a fiber can tell whether another one already replaced the one that failed. */
  readonly generation: number
}

/**
 * A session's link to T3: the current sign-in, the scope new sign-ins are
 * made in, and the process-wide lock that lets one sign-in happen at a time.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { connectionOf, type T3Link } from './reconnect.js'
 *
 * const origin = (link: T3Link) => Effect.map(connectionOf(link), (connection) => connection.session.origin)
 * ```
 */
export interface T3Link {
  /** The scope every sign-in scope is forked from, made inside the session scope when the link is opened. */
  readonly parent: Scope.Scope
  /** The sign-in in use. */
  readonly current: Ref.Ref<SignedIn>
  /** One sign-in at a time in this process. */
  readonly lock: Effect.Semaphore
  /** The sign-in the link last failed to replace in time, if any. */
  readonly gaveUp: Ref.Ref<GaveUp | undefined>
  /** Set once the session scope begins to close; no sign-in is made after that. */
  readonly closed: Ref.Ref<boolean>
}

/**
 * The pause before the next sign-in attempt: a quarter of a second, doubled
 * after each failed attempt, at most four seconds.
 *
 * @example
 * ```ts
 * import { Duration } from 'effect'
 * import { reconnectDelay } from './reconnect.js'
 *
 * Duration.toMillis(reconnectDelay(0)) // => 250
 * Duration.toMillis(reconnectDelay(10)) // => 4000
 * ```
 * @param attempt - How many attempts have failed before this pause, from 0.
 * @returns The pause.
 */
export function reconnectDelay(attempt: number): Duration.Duration {
  return Duration.millis(Math.min(FIRST_DELAY_MS * 2 ** Math.min(attempt, 16), LONGEST_DELAY_MS))
}

/**
 * Tells whether a failed call means the conversation itself is lost: T3 did
 * not answer, its connection broke, it no longer accepts the token, or it no
 * longer knows the conversation. Only then is signing in again worth trying.
 *
 * @example
 * ```ts
 * import { McpCallFailed } from './errors.js'
 * import { UNAUTHORISED } from './mcp.js'
 * import { isConnectionLost } from './reconnect.js'
 *
 * isConnectionLost(new McpCallFailed({ method: 'tools/call', code: UNAUTHORISED, message: 'Refused.' })) // => true
 * ```
 * @param error - The failure.
 * @returns True for a lost conversation.
 */
export function isConnectionLost(error: McpCallFailed): boolean {
  return error.code === UNREACHABLE || error.code === UNAUTHORISED || error.code === CONNECTION_DROPPED || error.code === SESSION_EXPIRED
}

/**
 * Finds T3 through its runtime file, which it rewrites when it restarts, signs
 * in within a new scope inside `parent`, and opens a conversation. When any
 * step fails or is stopped, the new scope is closed, revoking a token already
 * issued.
 *
 * @param parent - The session scope.
 * @returns The conversation and the scope that holds its token.
 */
function openSignIn(parent: Scope.Scope): Effect.Effect<Omit<SignedIn, 'generation'>, T3Unavailable | McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Forks the scope and signs in inside it.
     *
     * @returns The conversation and its scope.
     */
    function* () {
      const t3 = yield* T3Client
      const scope = yield* Scope.fork(parent, ExecutionStrategy.sequential)
      return yield* Effect.gen(
        /**
         * Locates T3, signs in and connects.
         *
         * @returns The conversation and its scope.
         */
        function* () {
          const server = yield* t3.locate
          const session = yield* Scope.extend(t3.signIn(server), scope)
          return { connection: yield* t3.connect(session), scope }
        },
      ).pipe(Effect.onExit(
        /**
         * Revokes the token of a sign-in that did not finish.
         *
         * @param exit - How the sign-in ended.
         * @returns An effect that closes the scope when the sign-in failed.
         */
        (exit) => Exit.isSuccess(exit) ? Effect.void : Scope.close(scope, Exit.void),
      ))
    },
  )
}

/**
 * Signs in to T3 for a session and makes its link. Closing `session`
 * revokes this token and every later one. The scope the sign-ins live in is
 * made now, so whatever the session adds to its scope later, such as the
 * fibers of its prompts, is closed before any token is revoked; and from the
 * moment the session scope starts to close, no new sign-in is made.
 *
 * @example
 * ```ts
 * import { Effect, Scope } from 'effect'
 * import { openLink } from './reconnect.js'
 *
 * const link = (scope: Scope.Scope) => Effect.flatMap(Effect.makeSemaphore(1), (lock) => openLink(scope, lock))
 * ```
 * @param session - The session scope.
 * @param lock - The process-wide sign-in lock.
 * @returns The link, signed in.
 */
export function openLink(session: Scope.Scope, lock: Effect.Semaphore): Effect.Effect<T3Link, T3Unavailable | McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Makes the sign-in scope, signs in under the lock and records the sign-in.
     *
     * @returns The link.
     */
    function* () {
      const parent = yield* Scope.fork(session, ExecutionStrategy.sequential)
      const closed = yield* Ref.make(false)
      // Added after the sign-in scope, so it runs before the tokens are revoked.
      yield* Scope.addFinalizer(session, Ref.set(closed, true))
      const signed = yield* lock.withPermits(1)(openSignIn(parent))
      return { parent, current: yield* Ref.make<SignedIn>({ ...signed, generation: 0 }), lock, gaveUp: yield* Ref.make<GaveUp | undefined>(undefined), closed }
    },
  )
}

/**
 * The conversation a link currently uses.
 *
 * @example
 * ```ts
 * import { connectionOf, type T3Link } from './reconnect.js'
 *
 * const connection = (link: T3Link) => connectionOf(link)
 * ```
 * @param link - The session's link.
 * @returns The current conversation.
 */
export function connectionOf(link: T3Link): Effect.Effect<McpConnection> {
  return Effect.map(
    Ref.get(link.current),
    /**
     * Takes the conversation.
     *
     * @param signed - The current sign-in.
     * @returns Its conversation.
     */
    (signed) => signed.connection,
  )
}

/**
 * Replaces the sign-in a failed call used, unless another fiber already did.
 * A conversation T3 no longer knows is first opened again with the same
 * token; otherwise the link signs in again, retrying with growing pauses
 * until the reconnect limit, counted from when the call first failed,
 * passes. The new sign-in is recorded before the old token is revoked.
 *
 * Once the link has given up on a sign-in, a call that fails on it again
 * within the reconnect limit tries to sign in only once, so the calls of one
 * prompt, and the fibers that waited for the lock meanwhile, do not each
 * wait the whole limit again. No sign-in is made once the session closes.
 *
 * @param link - The session's link.
 * @param seen - The generation of the sign-in the failed call used.
 * @param error - Why the call failed.
 * @param failedAt - When the call first failed, in milliseconds.
 * @returns An effect that succeeds once a newer sign-in is in place.
 */
function reconnect(link: T3Link, seen: number, error: McpCallFailed, failedAt: number): Effect.Effect<void, McpCallFailed, T3Client> {
  return link.lock.withPermits(1)(Effect.gen(
    /**
     * Opens the conversation again, or signs in again until it works or the limit passes.
     *
     * @returns Nothing.
     */
    function* () {
      const old = yield* Ref.get(link.current)
      if (old.generation !== seen) return
      if (yield* Ref.get(link.closed)) return yield* error
      const t3 = yield* T3Client
      if (error.code === SESSION_EXPIRED) {
        const again = yield* Effect.either(t3.connect(old.connection.session))
        if (again._tag === 'Right') return yield* Ref.set(link.current, { ...old, connection: again.right, generation: seen + 1 })
      }
      const limit = Duration.toMillis(yield* reconnectLimit)
      const gaveUp = yield* Ref.get(link.gaveUp)
      const quick = gaveUp !== undefined && gaveUp.generation === seen && (yield* Clock.currentTimeMillis) - gaveUp.at < limit
      for (let attempt = 0; ; attempt += 1) {
        if (yield* Ref.get(link.closed)) return yield* error
        const fresh = yield* Effect.either(openSignIn(link.parent))
        if (fresh._tag === 'Right') {
          yield* Ref.set(link.current, { ...fresh.right, generation: seen + 1 })
          // The old sign-in's release revokes its token only where the runtime file says T3 now is.
          return yield* Scope.close(old.scope, Exit.void)
        }
        const now = yield* Clock.currentTimeMillis
        const spent = now - failedAt
        if (quick || spent >= limit) {
          if (!quick) yield* Ref.set(link.gaveUp, { generation: seen, at: now })
          return yield* new McpCallFailed({ method: error.method, code: STOPPED_ANSWERING, message: STOPPED_SENTENCE })
        }
        yield* Effect.sleep(Duration.min(reconnectDelay(attempt), Duration.millis(limit - spent)))
      }
    },
  ))
}

/**
 * Sends one tool call over a session's link. When T3 does not answer, no
 * longer accepts the token or no longer knows the conversation, the link
 * signs in again, finding T3 afresh from its runtime file, and the call is
 * sent again; a call is sent at most {@link MAX_RECONNECTS} more times. A call
 * marked `once` whose connection broke after it may have reached T3 is not
 * sent again: the link signs in again and the call fails with
 * {@link CONNECTION_DROPPED}, for the caller to find out whether T3 acted on
 * it. When T3 does not come back within the reconnect limit, the call fails
 * with {@link STOPPED_ANSWERING}.
 *
 * @example
 * ```ts
 * import { linkCall, type T3Link } from './reconnect.js'
 * import { readThread } from './threads.js'
 *
 * const read = (link: T3Link) => linkCall(link, readThread('t1'))
 * ```
 * @template A - The decoded answer.
 * @param link - The session's link.
 * @param call - The tool call.
 * @returns The decoded answer.
 */
export function linkCall<A>(link: T3Link, call: ToolCall<A>): Effect.Effect<A, McpCallFailed, T3Client> {
  return Effect.gen(
    /**
     * Calls, and signs in again after a lost conversation.
     *
     * @returns The decoded answer.
     */
    function* () {
      const t3 = yield* T3Client
      let failedAt: number | undefined
      for (let tries = 0; ; tries += 1) {
        const signed = yield* Ref.get(link.current)
        const result = yield* Effect.either(t3.call(signed.connection, call))
        if (result._tag === 'Right') return result.right
        if (!isConnectionLost(result.left) || tries >= MAX_RECONNECTS) return yield* result.left
        failedAt ??= yield* Clock.currentTimeMillis
        yield* reconnect(link, signed.generation, result.left, failedAt)
        if (result.left.code === CONNECTION_DROPPED && call.once === true) return yield* result.left
      }
    },
  )
}
