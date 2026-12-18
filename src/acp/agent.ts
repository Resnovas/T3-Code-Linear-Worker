/**
 * @file src/acp/agent.ts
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

import type { CommandExecutor } from '@effect/platform/CommandExecutor'
import type { FileSystem } from '@effect/platform/FileSystem'
import { Cause, Deferred, Duration, Effect, Either, ExecutionStrategy, Exit, Fiber, FiberSet, HashMap, Option, Queue, Ref, Schema, Scope, Stream } from 'effect'
import { randomUUID } from 'node:crypto'
import { applyConfigChange, buildCatalog, type Catalog, configOptions, discoveryConfigOptions, initialSelection, type Selection } from '../catalog.js'
import { recordAlias, threadAlias } from '../aliases.js'
import { modelsMode } from '../environment.js'
import { InputEnded, type McpCallFailed, SessionFailed, T3NotRunning, type T3Unavailable, type ThreadGone } from '../errors.js'
import { CONNECTION_DROPPED, UNAUTHORISED, UNREACHABLE } from '../mcp.js'
import { connectionOf, openLink, STOPPED_ANSWERING } from '../reconnect.js'
import { GRANT_LIMIT, REVOKE_LIMIT } from '../sign-in.js'
import { T3Client, type T3ClientShape } from '../t3-client.js'
import { CLIENT_NAME, VERSION } from '../version.js'
import { classifySessionNew, takesForms } from './classify.js'
import { type Answer, encodeError, encodeNotification, encodeRequest, encodeResult, ErrorCode, type Incoming, parseLine, type RequestId } from './framing.js'
import type { Ask } from './pending.js'
import { sessionIdFor, threadIdFrom } from './prompt.js'
import { messageChunk, type SessionUpdate } from './relay.js'
import { admitPrompt, type Emit, type LoadedT3, makeThreadSession, type OpenedThread, openThread, requestCancel, resumeThread, runPrompt, type StopReason, type ThreadSession } from './session.js'
import { settleDoneSessions } from './done.js'
import { startWatching, stopBackground } from './foreign.js'
import { takesBackground } from './watch.js'

/** The longest finding or making the T3 project and thread may take once signed in. */
const OPEN_LIMIT = Duration.seconds(30)

/** Wording the worker reads as "signed out" or "session not found"; it never appears in other errors. */
const MISREAD_WORDING = /session.*not found|unknown session|authentication required|unauthenticated|not logged in/i

/** The longest a probe may take, from the request to the answer, revocation included. */
const PROBE_LIMIT = Duration.seconds(15)

/**
 * The longest the sign-in and model read may take. When it passes during the
 * token step, the sign-in still waits up to {@link GRANT_LIMIT} for T3's
 * answer, so the token can be revoked; a revocation takes at most
 * {@link REVOKE_LIMIT}. So the answer always comes within {@link PROBE_LIMIT}.
 */
const LOAD_LIMIT = Duration.subtract(Duration.subtract(PROBE_LIMIT, REVOKE_LIMIT), GRANT_LIMIT)

/**
 * The services the agent needs: the T3 Code client, the process runner that
 * asks git where a session's folder belongs, and the file system that keeps
 * the sessions moved to a new thread.
 *
 * @example
 * ```ts
 * import { NodeContext, NodeHttpClient } from '@effect/platform-node'
 * import { Layer } from 'effect'
 * import type { AgentServices } from './agent.js'
 * import { T3Client } from '../t3-client.js'
 *
 * const services = T3Client.layer.pipe(Layer.provide(Layer.merge(NodeContext.layer, NodeHttpClient.layer)))
 * ```
 */
export type AgentServices = T3Client | CommandExecutor | FileSystem

/** A session this process opened: a sign-in probe, a model discovery holding a T3 sign-in, or a real session on a T3 thread. */
type OpenSession =
  | { readonly _tag: 'probe' }
  | { readonly _tag: 'discovery'; readonly scope: Scope.CloseableScope; readonly catalog: Catalog; readonly selection: Ref.Ref<Selection | undefined> }
  | ThreadSession

/** What the agent remembers between messages. */
interface AgentState {
  /** The scope every session scope is forked from; closing it revokes every token. */
  readonly scope: Scope.Scope
  /** The client capabilities from `initialize`, used to tell the sign-in probe apart. */
  readonly clientCapabilities: Ref.Ref<unknown>
  /** The open sessions by id. */
  readonly sessions: Ref.Ref<HashMap.HashMap<string, OpenSession>>
  /** Completed when standard input ends, which stops a model discovery still in progress. */
  readonly inputEnded: Deferred.Deferred<void>
  /** Writes one line to the worker; lines from a prompt and from other answers never interleave. */
  readonly write: (line: string) => Effect.Effect<void>
  /** Held while one session signs in to T3 again, so the process signs in again once at a time. */
  readonly reconnecting: Effect.Semaphore
  /** The agent's own requests to the worker still waiting for an answer, by id. */
  readonly asks: Ref.Ref<HashMap.HashMap<RequestId, Deferred.Deferred<Answer>>>
  /** The number of the agent's last request to the worker. */
  readonly lastAsk: Ref.Ref<number>
}

/** The answer to one request: a result or an error with its code. */
type Reply =
  | { readonly _tag: 'result'; readonly value: unknown }
  | { readonly _tag: 'error'; readonly code: number; readonly message: string }

/**
 * Builds a successful reply.
 *
 * @param value - The result value.
 * @returns The reply.
 */
function ok(value: unknown): Reply {
  return { _tag: 'result', value }
}

/**
 * Builds an error reply.
 *
 * @param code - The JSON-RPC error code.
 * @param message - One plain sentence for the user.
 * @returns The reply.
 */
function failure(code: number, message: string): Reply {
  return { _tag: 'error', code, message }
}

/**
 * The `initialize` result: HTTP MCP servers and image prompts are accepted,
 * and sessions can be closed and resumed. `session/load` is not advertised.
 *
 * @returns The result object.
 */
function initializeResult(): unknown {
  return {
    protocolVersion: 1,
    agentCapabilities: {
      mcpCapabilities: { http: true, sse: false },
      promptCapabilities: { image: true },
      sessionCapabilities: { close: {}, resume: {} },
    },
    agentInfo: { name: CLIENT_NAME, title: 'T3 Code', version: VERSION },
    authMethods: [],
  }
}

const SessionRef = Schema.Struct({ sessionId: Schema.String })
const Resume = Schema.Struct({ sessionId: Schema.String, cwd: Schema.optional(Schema.String) })
const ConfigChange = Schema.Struct({ sessionId: Schema.String, configId: Schema.String, value: Schema.String })
const NewSession = Schema.Struct({ cwd: Schema.String })
const Prompt = Schema.Struct({ sessionId: Schema.String, prompt: Schema.Array(Schema.Unknown) })
const ToolCancel = Schema.Struct({ sessionId: Schema.String, toolCallId: Schema.String })
const decodeSessionRef = Schema.decodeUnknownOption(SessionRef)
const decodeToolCancel = Schema.decodeUnknownOption(ToolCancel)
const decodeResume = Schema.decodeUnknownOption(Resume)
const decodeConfigChange = Schema.decodeUnknownOption(ConfigChange)
const decodeNewSession = Schema.decodeUnknownOption(NewSession)
const decodePrompt = Schema.decodeUnknownOption(Prompt)

/**
 * Answers the sign-in probe from T3's runtime file and a process check only.
 * It never signs in: the worker repeats this probe every few minutes, and a
 * sign-in each time would leave tokens behind.
 *
 * @param state - The agent state.
 * @returns The reply.
 */
function answerSignInProbe(state: AgentState): Effect.Effect<Reply, never, AgentServices> {
  return Effect.gen(
    /**
     * Checks that T3 is running, then records the probe session.
     *
     * @returns A session id, or the signed-out error.
     */
    function* () {
      const located = yield* Effect.either(Effect.flatMap(T3Client, locate))
      if (Either.isLeft(located)) return failure(ErrorCode.signedOut, located.left.message)
      const sessionId = 'probe-' + randomUUID()
      yield* Ref.update(state.sessions, HashMap.set<string, OpenSession>(sessionId, { _tag: 'probe' }))
      return ok({ sessionId })
    },
  )
}

/**
 * Signs in, reads T3's models and builds the list the worker is offered. The
 * sign-in lives in the given scope, so closing that scope revokes it; when T3
 * restarts, the link signs in again in the same scope.
 *
 * @param state - The agent state.
 * @param scope - The session's own scope.
 * @returns The link to T3 and the model list.
 */
function loadCatalog(state: AgentState, scope: Scope.Scope): Effect.Effect<LoadedT3, T3Unavailable | McpCallFailed, AgentServices> {
  return Effect.gen(
    /**
     * Runs the sign-in and capability read inside the session scope.
     *
     * @returns The link and the model list.
     */
    function* () {
      const t3 = yield* T3Client
      const link = yield* openLink(scope, state.reconnecting)
      const capabilities = yield* t3.capabilities(yield* connectionOf(link))
      return { link, catalog: buildCatalog(capabilities, yield* modelsMode) }
    },
  )
}

/**
 * Runs the T3 client's `locate` operation.
 *
 * @param t3 - The T3 client.
 * @returns The trusted server.
 */
function locate(t3: T3ClientShape): T3ClientShape['locate'] {
  return t3.locate
}

/** The sentence for a discovery stopped by the end of input. */
const DISCOVERY_STOPPED = 'Linear\'s worker stopped the agent before T3 Code listed its models.'

/** The sentence for a session stopped by the end of input while it was being opened. */
const OPEN_STOPPED = 'Linear\'s worker stopped the agent before T3 Code opened the thread.'

/**
 * Waits for the end of standard input, then fails so that a discovery or a
 * session still being opened stops at once.
 *
 * @param state - The agent state.
 * @param message - The sentence to fail with.
 * @returns An effect that fails when the input ends.
 */
function untilInputEnds(state: AgentState, message: string): Effect.Effect<never, InputEnded> {
  return Effect.zipRight(Deferred.await(state.inputEnded), new InputEnded({ message }))
}

/**
 * Maps a discovery failure to its reply: T3 being unavailable reads as signed
 * out; anything else is an internal error.
 *
 * @param error - Why the models could not be loaded.
 * @returns The error reply with its code.
 */
function discoveryFailure(error: T3Unavailable | McpCallFailed | InputEnded): Reply {
  return error._tag === 'McpCallFailed' || error._tag === 'InputEnded' ? failure(ErrorCode.internal, error.message) : failure(ErrorCode.signedOut, error.message)
}

/**
 * Answers model discovery: signs in, reads the models and keeps the sign-in
 * open until `session/close` or the end of input, when it is revoked. A
 * failure, the time limit or the end of input stops the discovery at once and
 * closes the scope, revoking any token. The one wait is for a token request
 * already sent: T3 may have issued that token, so its answer is awaited, for
 * up to {@link GRANT_LIMIT}, and the token revoked. The answer comes within
 * {@link PROBE_LIMIT}.
 *
 * @param state - The agent state.
 * @returns The reply.
 */
function answerDiscovery(state: AgentState): Effect.Effect<Reply, never, AgentServices> {
  return Effect.gen(
    /**
     * Forks a scope for the session, loads the catalog in it and records it.
     *
     * @returns The session id with its config options, or an error.
     */
    function* () {
      if (yield* Deferred.isDone(state.inputEnded)) return discoveryFailure(new InputEnded({ message: DISCOVERY_STOPPED }))
      const scope = yield* Scope.fork(state.scope, ExecutionStrategy.sequential)
      const loaded = yield* loadCatalog(state, scope).pipe(
        Effect.timeoutFail({
          duration: LOAD_LIMIT,
          /**
           * Reports T3 taking longer than the worker waits.
           *
           * @returns The failure shown to the user.
           */
          onTimeout: () => new T3NotRunning({ message: 'T3 Code did not answer within ' + String(Duration.toSeconds(LOAD_LIMIT)) + ' seconds.' }),
        }),
        Effect.raceFirst(untilInputEnds(state, DISCOVERY_STOPPED)),
        Effect.either,
      )
      if (Either.isLeft(loaded)) {
        yield* Scope.close(scope, Exit.void)
        return discoveryFailure(loaded.left)
      }
      const catalog = loaded.right.catalog
      const selection = initialSelection(catalog)
      const sessionId = 'models-' + randomUUID()
      const open: OpenSession = { _tag: 'discovery', scope, catalog, selection: yield* Ref.make(selection) }
      yield* Ref.update(state.sessions, HashMap.set<string, OpenSession>(sessionId, open))
      return ok({ sessionId, configOptions: discoveryConfigOptions(catalog, selection) })
    },
  )
}

/**
 * Maps a failure to open or resume a session to its reply. T3 being
 * unavailable, no longer accepting the sign-in or no longer answering reads
 * as signed out; a missing thread on resume, or one that cannot be carried
 * on, reads as a missing session; anything else is an internal error with
 * T3's own sentence.
 *
 * @param error - Why the session could not be opened.
 * @param resuming - Whether the session was being resumed.
 * @returns The error reply with its code.
 */
function sessionFailure(error: T3Unavailable | McpCallFailed | SessionFailed | ThreadGone | InputEnded, resuming: boolean): Reply {
  if (error._tag === 'SessionFailed' || error._tag === 'InputEnded') return failure(ErrorCode.internal, error.message)
  if (error._tag === 'ThreadGone') return failure(ErrorCode.sessionNotFound, error.message)
  if (error._tag !== 'McpCallFailed') return failure(ErrorCode.signedOut, error.message)
  if (resuming && error.code === 'thread_not_found') return failure(ErrorCode.sessionNotFound, 'The T3 thread for this session was not found.')
  if (error.code === UNREACHABLE || error.code === CONNECTION_DROPPED || error.code === UNAUTHORISED || error.code === STOPPED_ANSWERING) return failure(ErrorCode.signedOut, error.message)
  return failure(ErrorCode.internal, error.message)
}

/**
 * Opens a session on a T3 thread: signs in within {@link LOAD_LIMIT}, finds or
 * opens the thread within {@link OPEN_LIMIT}, and records the session under an
 * id made from the thread id. The end of input stops it at once and revokes
 * the sign-in; so does any failure.
 *
 * A resumed session whose thread was replaced keeps the id the worker knows,
 * and the move is recorded so a later resume finds the new thread.
 *
 * @param state - The agent state.
 * @param open - Finds or opens the thread once signed in.
 * @param resumed - The session id being resumed, if this resumes one.
 * @returns The session id with the full config options, or an error.
 */
function answerThreadSession(
  state: AgentState,
  open: (loaded: LoadedT3) => Effect.Effect<OpenedThread, SessionFailed | ThreadGone | McpCallFailed, AgentServices>,
  resumed: string | undefined,
): Effect.Effect<Reply, never, AgentServices> {
  return Effect.gen(
    /**
     * Forks a scope, opens the thread in it and records the session.
     *
     * @returns The reply.
     */
    function* () {
      const resuming = resumed !== undefined
      if (yield* Deferred.isDone(state.inputEnded)) return sessionFailure(new InputEnded({ message: OPEN_STOPPED }), resuming)
      const scope = yield* Scope.fork(state.scope, ExecutionStrategy.sequential)
      const opened = yield* Effect.gen(
        /**
         * Signs in, opens the thread and builds the session.
         *
         * @returns The session.
         */
        function* () {
          const loaded = yield* loadCatalog(state, scope).pipe(Effect.timeoutFail({
            duration: LOAD_LIMIT,
            /**
             * Reports T3 taking longer than the worker waits.
             *
             * @returns The failure shown to the user.
             */
            onTimeout: () => new T3NotRunning({ message: 'T3 Code did not answer within ' + String(Duration.toSeconds(LOAD_LIMIT)) + ' seconds.' }),
          }))
          const thread = yield* open(loaded).pipe(Effect.timeoutFail({
            duration: OPEN_LIMIT,
            /**
             * Reports a thread that took too long to open.
             *
             * @returns The failure shown to the user.
             */
            onTimeout: () => new SessionFailed({ message: 'T3 Code did not open the thread within ' + String(Duration.toSeconds(OPEN_LIMIT)) + ' seconds.' }),
          }))
          if (resumed !== undefined && thread.notice !== undefined) yield* recordAlias(resumed, thread.threadId)
          return yield* makeThreadSession(scope, loaded, thread)
        },
      ).pipe(Effect.raceFirst(untilInputEnds(state, OPEN_STOPPED)), Effect.either)
      if (Either.isLeft(opened)) {
        yield* Scope.close(scope, Exit.void)
        return sessionFailure(opened.left, resuming)
      }
      const session = opened.right
      const sessionId = resumed ?? sessionIdFor(session.threadId)
      const previous = HashMap.get(yield* Ref.get(state.sessions), sessionId)
      if (Option.isSome(previous) && previous.value._tag !== 'probe') yield* Scope.close(previous.value.scope, Exit.void)
      yield* Ref.update(state.sessions, HashMap.set<string, OpenSession>(sessionId, session))
      yield* startWatching(session, updatesFor(state, sessionId), takesBackground(yield* Ref.get(state.clientCapabilities)))
      // Settles the T3 threads of Linear sessions marked done since the last sweep, in the background.
      yield* Effect.forkIn(settleDoneSessions(session.link), session.scope)
      return ok({ sessionId, configOptions: configOptions(session.catalog, yield* Ref.get(session.selection)) })
    },
  )
}

/**
 * Answers `session/resume`: finds the thread the session id names, or the one
 * it was moved to, and opens it again. The relay of the next prompt starts at
 * the thread's current end. A thread archived in T3, or one that now works in
 * another folder, is replaced by a new thread in the folder the worker gave;
 * the session keeps its id, and its next prompt says why.
 *
 * @param state - The agent state.
 * @param params - The request parameters.
 * @returns The reply.
 */
function answerResume(state: AgentState, params: unknown): Effect.Effect<Reply, never, AgentServices> {
  return Effect.gen(
    /**
     * Decodes the request and opens the session's thread.
     *
     * @returns The reply.
     */
    function* () {
      const ref = decodeResume(params)
      if (Option.isNone(ref)) return failure(ErrorCode.invalidParams, 'The session/resume parameters are not valid.')
      const { sessionId, cwd } = ref.value
      const moved = yield* threadAlias(sessionId)
      const threadId = Option.isSome(moved) ? moved : threadIdFrom(sessionId)
      if (Option.isNone(threadId)) return failure(ErrorCode.internal, 'This agent cannot read the session id ' + sessionId + '.')
      return yield* answerThreadSession(
        state,
        /**
         * Opens the named thread, or a replacement for it.
         *
         * @param loaded - T3 signed in, with its models.
         * @returns The opened thread.
         */
        (loaded) => Effect.flatMap(
          heldThreads(state),
          /**
           * Opens the thread, leaving alone those other sessions hold.
           *
           * @param held - The threads of the sessions this process has open.
           * @returns The opened thread.
           */
          (held) => resumeThread(loaded, threadId.value, cwd, held),
        ),
        sessionId,
      )
    },
  )
}

/**
 * Lists the threads of the real sessions this process has open, which a new
 * session must not reuse.
 *
 * @param state - The agent state.
 * @returns The thread ids.
 */
function heldThreads(state: AgentState): Effect.Effect<ReadonlySet<string>> {
  return Effect.map(
    Ref.get(state.sessions),
    /**
     * Collects the thread ids.
     *
     * @param sessions - The open sessions.
     * @returns The thread ids of the real ones.
     */
    (sessions) => {
      const held = new Set<string>()
      for (const open of HashMap.values(sessions)) if (open._tag === 'thread') held.add(open.threadId)
      return held
    },
  )
}

/**
 * Answers `session/new` according to what the request is for.
 *
 * @param state - The agent state.
 * @param params - The request parameters.
 * @returns The reply.
 */
function answerSessionNew(state: AgentState, params: unknown): Effect.Effect<Reply, never, AgentServices> {
  return Effect.gen(
    /**
     * Classifies the request and hands it to the matching answer.
     *
     * @returns The reply.
     */
    function* () {
      const kind = classifySessionNew(yield* Ref.get(state.clientCapabilities), params)
      if (kind === 'session') {
        const request = decodeNewSession(params)
        if (Option.isNone(request)) return failure(ErrorCode.invalidParams, 'The session/new parameters are not valid.')
        return yield* answerThreadSession(
          state,
          /**
           * Finds or launches the thread for the folder.
           *
           * @param loaded - T3 signed in, with its models.
           * @returns The opened thread.
           */
          (loaded) => Effect.flatMap(
            heldThreads(state),
            /**
             * Opens the thread, leaving alone those other sessions hold.
             *
             * @param held - The threads of the sessions this process has open.
             * @returns The opened thread.
             */
            (held) => openThread(loaded, request.value.cwd, held),
          ),
          undefined,
        )
      }
      if (kind === 'sign-in-probe') return yield* answerSignInProbe(state)
      return yield* answerDiscovery(state)
    },
  )
}

/**
 * Answers `session/set_config_option` with the full config option list after
 * the change, which is what the worker reads back. On a real session the T3
 * thread is switched to the new choice just before the next message is sent.
 *
 * @param state - The agent state.
 * @param params - The request parameters.
 * @returns The reply.
 */
function answerSetConfigOption(state: AgentState, params: unknown): Effect.Effect<Reply> {
  return Effect.gen(
    /**
     * Finds the session, applies the change and lists the options again.
     *
     * @returns The reply.
     */
    function* () {
      const change = decodeConfigChange(params)
      if (Option.isNone(change)) return failure(ErrorCode.invalidParams, 'The session/set_config_option parameters are not valid.')
      const open = HashMap.get(yield* Ref.get(state.sessions), change.value.sessionId)
      if (Option.isNone(open)) return failure(ErrorCode.invalidParams, 'This process has no open session with the id ' + change.value.sessionId + '.')
      if (open.value._tag === 'probe') return failure(ErrorCode.invalidParams, 'That session has no settings to change.')
      const current = yield* Ref.get(open.value.selection)
      if (current === undefined) return failure(ErrorCode.invalidParams, 'T3 Code offers no models to choose from.')
      const next = applyConfigChange(open.value.catalog, current, change.value.configId, change.value.value)
      if (Either.isLeft(next)) return failure(ErrorCode.invalidParams, next.left)
      yield* Ref.set(open.value.selection, next.right)
      if (open.value._tag === 'thread') yield* Ref.set(open.value.dirty, true)
      return ok({ configOptions: configOptions(open.value.catalog, next.right) })
    },
  )
}

/**
 * Answers `session/close`: stops a prompt still running, which is answered
 * `cancelled`, and revokes the session's sign-in, if it holds one, before
 * replying, because the worker stops the process soon after.
 *
 * @param state - The agent state.
 * @param params - The request parameters.
 * @returns The reply, always an empty result.
 */
function answerClose(state: AgentState, params: unknown): Effect.Effect<Reply> {
  return Effect.gen(
    /**
     * Removes the session and closes its scope.
     *
     * @returns An empty result.
     */
    function* () {
      const ref = decodeSessionRef(params)
      if (Option.isNone(ref)) return ok({})
      const open = HashMap.get(yield* Ref.get(state.sessions), ref.value.sessionId)
      yield* Ref.update(state.sessions, HashMap.remove(ref.value.sessionId))
      if (Option.isSome(open) && open.value._tag !== 'probe') yield* Scope.close(open.value.scope, Exit.void)
      return ok({})
    },
  )
}

/**
 * Answers the worker's `tool_call/cancel` request for the background work a
 * session reported, the relay of a run started in T3: the relay stops and
 * the session is muted until the next prompt, while the run goes on in T3.
 *
 * @param state - The agent state.
 * @param params - The request parameters.
 * @returns The reply, an empty result once the relay is stopped.
 */
function answerToolCancel(state: AgentState, params: unknown): Effect.Effect<Reply> {
  return Effect.gen(
    /**
     * Decodes the request and stops the session's relay.
     *
     * @returns The reply.
     */
    function* () {
      const request = decodeToolCancel(params)
      if (Option.isNone(request)) return failure(ErrorCode.invalidParams, 'The tool_call/cancel parameters are not valid.')
      const found = yield* findThreadSession(state, request.value.sessionId)
      if (Either.isLeft(found)) return found.left
      const watch = found.right.watch
      if (watch === undefined) return failure(ErrorCode.invalidParams, 'That session reports no background work.')
      yield* stopBackground(watch, (yield* Ref.get(found.right.cancels)).length > 0)
      return ok({})
    },
  )
}

/**
 * Answers one request.
 *
 * @param state - The agent state.
 * @param method - The JSON-RPC method.
 * @param params - The request parameters.
 * @returns The reply.
 */
function answer(state: AgentState, method: string, params: unknown): Effect.Effect<Reply, never, AgentServices> {
  switch (method) {
    case 'initialize': {
      const capabilities = typeof params === 'object' && params !== null && 'clientCapabilities' in params ? params.clientCapabilities : undefined
      return Effect.as(Ref.set(state.clientCapabilities, capabilities), ok(initializeResult()))
    }
    case 'session/new':
      return answerSessionNew(state, params)
    case 'session/set_config_option':
      return answerSetConfigOption(state, params)
    case 'session/close':
      return answerClose(state, params)
    case 'session/resume':
      return answerResume(state, params)
    case 'tool_call/cancel':
      return answerToolCancel(state, params)
    default:
      return Effect.succeed(failure(ErrorCode.methodNotFound, 'The method ' + method + ' is not supported by this agent.'))
  }
}

/**
 * Turns a reply into the line written to standard output. An error message
 * with wording the worker reads as "signed out" or "session not found" is
 * replaced, unless it is the missing-session error itself.
 *
 * @param id - The request being answered.
 * @param reply - The result or error to send.
 * @returns One line of JSON.
 */
function encodeReply(id: RequestId, reply: Reply): string {
  if (reply._tag === 'result') return encodeResult(id, reply.value)
  const misread = reply.code !== ErrorCode.sessionNotFound && MISREAD_WORDING.test(reply.message)
  return encodeError(id, reply.code, misread ? 'T3 Code reported a problem in words this agent cannot pass on.' : reply.message)
}

/**
 * Finds the real session a request names.
 *
 * @param state - The agent state.
 * @param sessionId - The id the request names.
 * @returns The session, or an error reply.
 */
function findThreadSession(state: AgentState, sessionId: string): Effect.Effect<Either.Either<ThreadSession, Reply>> {
  return Effect.gen(
    /**
     * Looks the session up.
     *
     * @returns The session, or an error reply.
     */
    function* () {
      const open = HashMap.get(yield* Ref.get(state.sessions), sessionId)
      if (Option.isNone(open)) return Either.left(failure(ErrorCode.invalidParams, 'This process has no open session with the id ' + sessionId + '.'))
      if (open.value._tag !== 'thread') return Either.left(failure(ErrorCode.invalidParams, 'That session cannot take messages.'))
      return Either.right(open.value)
    },
  )
}

/** The answer to a question the worker can no longer give, because its input ended. */
const INPUT_ENDED_ANSWER: Answer = { _tag: 'error', code: ErrorCode.internal, message: 'Linear\'s worker stopped before it answered.' }

/**
 * Sends the worker a request of the agent's own and waits for its answer.
 * The answer arrives in the reader, which hands it over through
 * {@link takeAnswer}; when the input has ended the request is not sent and the
 * answer is an error. Interrupting the wait forgets the request, so a late
 * answer is ignored.
 *
 * @param state - The agent state.
 * @param method - The request method, such as `elicitation/create`.
 * @param params - The request parameters.
 * @returns The worker's answer.
 */
function askWorker(state: AgentState, method: string, params: unknown): Effect.Effect<Answer> {
  return Effect.gen(
    /**
     * Records the request, sends it and waits.
     *
     * @returns The answer.
     */
    function* () {
      if (yield* Deferred.isDone(state.inputEnded)) return INPUT_ENDED_ANSWER
      const id: RequestId = 't3-linear-ask-' + String(yield* Ref.updateAndGet(state.lastAsk, increment))
      const answer = yield* Deferred.make<Answer>()
      return yield* Effect.acquireUseRelease(
        Ref.update(state.asks, HashMap.set<RequestId, Deferred.Deferred<Answer>>(id, answer)),
        /**
         * Sends the request and waits for its answer.
         *
         * @returns The answer.
         */
        () => Effect.zipRight(state.write(encodeRequest(id, method, params)), Deferred.await(answer)),
        /**
         * Forgets the request, answered or not.
         *
         * @returns An effect that removes it.
         */
        () => Ref.update(state.asks, HashMap.remove<RequestId>(id)),
      )
    },
  )
}

/**
 * Numbers the next request of the agent's own.
 *
 * @param count - The number of the last request sent.
 * @returns One more than that.
 */
function increment(count: number): number {
  return count + 1
}

/**
 * Answers every request of the agent's own still waiting with an error, once
 * the input has ended and no answer can come.
 *
 * @param state - The agent state.
 * @returns An effect that completes once every waiting request is answered.
 */
function failAsks(state: AgentState): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Completes the waiting requests.
     *
     * @returns Nothing.
     */
    function* () {
      for (const answer of HashMap.values(yield* Ref.getAndSet(state.asks, HashMap.empty()))) yield* Deferred.succeed(answer, INPUT_ENDED_ANSWER)
    },
  )
}

/**
 * Hands the worker's answer to the request waiting for it. An answer to a
 * request no longer waiting, or never sent, is ignored.
 *
 * @param state - The agent state.
 * @param id - The id of the request answered.
 * @param answer - The worker's answer.
 * @returns An effect that completes at once.
 */
function takeAnswer(state: AgentState, id: RequestId, answer: Answer): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Finds the waiting request and completes it.
     *
     * @returns Nothing.
     */
    function* () {
      const waiting = HashMap.get(yield* Ref.get(state.asks), id)
      if (Option.isSome(waiting)) yield* Deferred.succeed(waiting.value, answer)
    },
  )
}

/**
 * Makes the way one session's updates reach the worker.
 *
 * @param state - The agent state.
 * @param sessionId - The session the updates belong to.
 * @returns Sends one `session/update` for the session.
 */
function updatesFor(state: AgentState, sessionId: string): Emit {
  return (
    /**
     * Writes one update as a notification.
     *
     * @param update - The `update` object of the notification.
     * @returns An effect that writes one line.
     */
    (update: SessionUpdate) => state.write(encodeNotification('session/update', { sessionId, update }))
  )
}

/**
 * Answers one prompt in a fiber of the session's own, so that `session/cancel`,
 * `session/set_config_option` and `session/close` are handled while it runs.
 * The prompt is answered exactly once: with its stop reason, with `cancelled`
 * when the session closes or the input ends, or with `end_turn` after one
 * sentence when it fails unexpectedly.
 *
 * @param state - The agent state.
 * @param session - The open thread session the prompt is for.
 * @param sessionId - The session id the updates carry.
 * @param id - The request being answered.
 * @param blocks - The prompt's content blocks.
 * @returns An effect that starts the fiber.
 */
function startPrompt(state: AgentState, session: ThreadSession, sessionId: string, id: RequestId, blocks: ReadonlyArray<unknown>): Effect.Effect<void, never, AgentServices> {
  const emit = updatesFor(state, sessionId)
  /**
   * Asks the worker one question for this session.
   *
   * @param method - The request method, such as `elicitation/create`.
   * @param params - The request parameters, without the session id.
   * @returns The worker's answer.
   */
  const ask: Ask = (method, params) => askWorker(state, method, { ...params, sessionId })
  /**
   * Builds the prompt's fiber, which answers exactly once.
   *
   * @param cancel - The prompt's cancel signal.
   * @returns An effect that writes the answer.
   */
  const answered = (cancel: Deferred.Deferred<void>) => Effect.uninterruptibleMask(
    /**
     * Runs the prompt where it can be interrupted, then always answers.
     *
     * @param restore - Makes the prompt itself interruptible.
     * @returns An effect that writes the answer.
     */
    (restore) => restore(Effect.flatMap(
      Ref.get(state.clientCapabilities),
      /**
       * Runs the prompt, letting T3's questions reach a worker that takes forms.
       *
       * @param capabilities - The client capabilities from `initialize`.
       * @returns The stop reason.
       */
      (capabilities) => runPrompt(session, blocks, emit, cancel, takesForms(capabilities) ? ask : undefined),
    )).pipe(
      Effect.catchAllCause(
        /**
         * Answers a stopped prompt `cancelled` and an unexpected failure with one sentence.
         *
         * @param cause - Why the prompt did not finish.
         * @returns The stop reason.
         */
        (cause): Effect.Effect<StopReason> => Cause.isInterruptedOnly(cause)
          ? Effect.succeed('cancelled')
          : Effect.as(emit(messageChunk('t3-linear-' + randomUUID(), 'T3 Code could not run this message, because the agent failed unexpectedly.')), 'end_turn'),
      ),
      Effect.flatMap(
        /**
         * Writes the answer.
         *
         * @param stopReason - Why the turn ended.
         * @returns An effect that writes one line.
         */
        (stopReason) => state.write(encodeResult(id, { stopReason })),
      ),
    ),
  )
  // The cancel signal is recorded before the fiber starts, so a cancel read
  // right after this prompt finds it.
  return Effect.flatMap(
    admitPrompt(session),
    /**
     * Starts the prompt's fiber.
     *
     * @param cancel - The prompt's cancel signal.
     * @returns An effect that completes once the fiber has started.
     */
    (cancel) => Effect.asVoid(FiberSet.run(session.prompts, answered(cancel))),
  )
}

/**
 * Handles `session/prompt`: starts the prompt, or answers at once when the
 * request is not valid.
 *
 * @param state - The agent state.
 * @param id - The request being answered.
 * @param params - The request parameters.
 * @returns An effect that completes once the prompt has started or been refused.
 */
function handlePrompt(state: AgentState, id: RequestId, params: unknown): Effect.Effect<void, never, AgentServices> {
  return Effect.gen(
    /**
     * Decodes the request, finds the session and starts the prompt.
     *
     * @returns Nothing.
     */
    function* () {
      const request = decodePrompt(params)
      if (Option.isNone(request)) return yield* state.write(encodeReply(id, failure(ErrorCode.invalidParams, 'The session/prompt parameters are not valid.')))
      const found = yield* findThreadSession(state, request.value.sessionId)
      if (Either.isLeft(found)) return yield* state.write(encodeReply(id, found.left))
      yield* startPrompt(state, found.right, request.value.sessionId, id, request.value.prompt)
    },
  )
}

/**
 * Handles a notification: `session/cancel` stops the prompt in progress, if
 * any; every other notification is ignored.
 *
 * @param state - The agent state.
 * @param method - The JSON-RPC method name, such as `session/cancel`.
 * @param params - The notification parameters.
 * @returns An effect that completes at once.
 */
function handleNotification(state: AgentState, method: string, params: unknown): Effect.Effect<void> {
  if (method !== 'session/cancel') return Effect.void
  const ref = decodeSessionRef(params)
  if (Option.isNone(ref)) return Effect.void
  return Effect.flatMap(
    findThreadSession(state, ref.value.sessionId),
    /**
     * Cancels the prompt of a real session.
     *
     * @param found - The session, or an error reply that is not sent.
     * @returns An effect that completes at once.
     */
    (found) => Either.isRight(found) ? requestCancel(found.right) : Effect.void,
  )
}

/**
 * Handles one message. Notifications get no answer; a prompt is answered from
 * its own fiber; every other request gets exactly one line back, even when
 * handling it fails unexpectedly.
 *
 * @param state - The agent state.
 * @param message - The parsed message.
 * @returns An effect that completes once any answer is written, or the prompt has started.
 */
function handleMessage(state: AgentState, message: Incoming): Effect.Effect<void, never, AgentServices> {
  if (message._tag === 'response') return takeAnswer(state, message.id, message.answer)
  if (message._tag === 'notification') return handleNotification(state, message.method, message.params)
  if (message.method === 'session/prompt') return handlePrompt(state, message.id, message.params)
  return answer(state, message.method, message.params).pipe(
    Effect.catchAllCause(
      /**
       * Answers an unexpected failure with a plain internal error.
       *
       * @param cause - The failure.
       * @returns An internal error reply.
       */
      (cause) => Effect.succeed(failure(ErrorCode.internal, 'The agent failed while handling ' + message.method + ': ' + Cause.pretty(cause).split('\n')[0] + '.')),
    ),
    Effect.flatMap(
      /**
       * Writes the reply.
       *
       * @param reply - The reply to write.
       * @returns An effect that writes one line.
       */
      (reply) => state.write(encodeReply(message.id, reply)),
    ),
  )
}

/**
 * Runs the ACP agent over a stream of input text until the input ends, then
 * revokes every T3 sign-in it still holds. Lines that are not JSON-RPC are
 * ignored; messages are handled one at a time, in order. The input is read
 * apart from the handling, so its end is noticed at once: a model discovery
 * still in progress stops and revokes its sign-in straight away, rather than
 * after T3 lists the models, because the worker kills the process soon after.
 * Only a token request already sent is let finish, for up to
 * {@link GRANT_LIMIT}, so that its token can be revoked too.
 *
 * @example
 * ```ts
 * import { NodeContext, NodeHttpClient } from '@effect/platform-node'
 * import { Effect, Layer, Stream } from 'effect'
 * import { runAgent } from './agent.js'
 * import { T3Client } from '../t3-client.js'
 *
 * const lines: Array<string> = []
 * const program = runAgent(
 *   Stream.make('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n'),
 *   (line) => Effect.sync(() => lines.push(line)),
 * ).pipe(Effect.provide(T3Client.layer.pipe(Layer.provide(Layer.merge(NodeContext.layer, NodeHttpClient.layer)))))
 * ```
 * @template E - The input stream's failure type.
 * @template R - The input stream's requirements.
 * @param input - The text arriving on standard input, in chunks of any size.
 * @param write - Writes one line, without its newline, to the worker.
 * @returns An effect that completes when the input ends and every sign-in is revoked.
 */
export function runAgent<E, R>(input: Stream.Stream<string, E, R>, write: (line: string) => Effect.Effect<void>): Effect.Effect<void, E, R | AgentServices> {
  return Effect.scoped(Effect.gen(
    /**
     * Sets up the state, reads the input in its own fiber and handles each
     * message in turn.
     *
     * @returns Nothing.
     */
    function* () {
      const writing = yield* Effect.makeSemaphore(1)
      const state: AgentState = {
        scope: yield* Effect.scope,
        clientCapabilities: yield* Ref.make<unknown>(undefined),
        sessions: yield* Ref.make(HashMap.empty<string, OpenSession>()),
        inputEnded: yield* Deferred.make<void>(),
        /**
         * Writes one line while holding the output lock.
         *
         * @param line - The line, without its newline.
         * @returns An effect that writes it.
         */
        write: (line) => writing.withPermits(1)(write(line)),
        reconnecting: yield* Effect.makeSemaphore(1),
        asks: yield* Ref.make(HashMap.empty<RequestId, Deferred.Deferred<Answer>>()),
        lastAsk: yield* Ref.make(0),
      }
      const messages = yield* Queue.unbounded<Option.Option<Incoming>>()
      const reader = yield* input.pipe(
        Stream.splitLines,
        Stream.runForEach(
          /**
           * Parses one line: an answer to the agent's own request is handed
           * over at once, so it never waits behind other messages; any other
           * message is queued.
           *
           * @param line - One line of input.
           * @returns An effect that completes once the line is handled or queued.
           */
          (line) => {
            const message = parseLine(line)
            if (Option.isNone(message)) return Effect.void
            if (message.value._tag === 'response') return takeAnswer(state, message.value.id, message.value.answer)
            return Queue.offer(messages, message)
          },
        ),
        Effect.ensuring(Effect.zipRight(Effect.zipRight(Deferred.succeed(state.inputEnded, undefined), failAsks(state)), Queue.offer(messages, Option.none()))),
        Effect.fork,
      )
      yield* Stream.fromQueue(messages).pipe(
        Stream.takeWhile(Option.isSome),
        Stream.runForEach(
          /**
           * Handles one queued message.
           *
           * @param message - The queued message.
           * @returns An effect that completes once any answer is written.
           */
          (message) => handleMessage(state, message.value),
        ),
      )
      yield* Fiber.join(reader)
    },
  ))
}
