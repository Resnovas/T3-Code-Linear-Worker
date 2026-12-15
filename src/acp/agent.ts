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

import { Cause, Deferred, Duration, Effect, Either, ExecutionStrategy, Exit, Fiber, HashMap, Option, Queue, Ref, Schema, Scope, Stream } from 'effect'
import { randomUUID } from 'node:crypto'
import { applyConfigChange, buildCatalog, type Catalog, configOptions, discoveryConfigOptions, initialSelection, type Selection } from '../catalog.js'
import { modelsMode } from '../environment.js'
import { InputEnded, type McpCallFailed, T3NotRunning, type T3Unavailable } from '../errors.js'
import { GRANT_LIMIT, REVOKE_LIMIT } from '../sign-in.js'
import { T3Client, type T3ClientShape } from '../t3-client.js'
import { CLIENT_NAME, VERSION } from '../version.js'
import { classifySessionNew } from './classify.js'
import { encodeError, encodeResult, ErrorCode, type Incoming, parseLine, type RequestId } from './framing.js'

/** The sentence every real-session request gets until sessions are implemented. */
const NO_SESSIONS_YET = 'This build does not run sessions yet.'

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
 * The services the agent needs: only the T3 Code client.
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
export type AgentServices = T3Client

/** A session this process opened: a sign-in probe, or a model discovery holding a T3 sign-in. */
type OpenSession =
  | { readonly _tag: 'probe' }
  | { readonly _tag: 'discovery'; readonly scope: Scope.CloseableScope; readonly catalog: Catalog; readonly selection: Ref.Ref<Selection | undefined> }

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
 * The `initialize` result: HTTP MCP servers are accepted, and sessions can be
 * closed and resumed. Image prompts and `session/load` are not advertised.
 *
 * @returns The result object.
 */
function initializeResult(): unknown {
  return {
    protocolVersion: 1,
    agentCapabilities: {
      mcpCapabilities: { http: true, sse: false },
      sessionCapabilities: { close: {}, resume: {} },
    },
    agentInfo: { name: CLIENT_NAME, title: 'T3 Code', version: VERSION },
    authMethods: [],
  }
}

const SessionRef = Schema.Struct({ sessionId: Schema.String })
const ConfigChange = Schema.Struct({ sessionId: Schema.String, configId: Schema.String, value: Schema.String })
const decodeSessionRef = Schema.decodeUnknownOption(SessionRef)
const decodeConfigChange = Schema.decodeUnknownOption(ConfigChange)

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
 * sign-in lives in the given scope, so closing that scope revokes it.
 *
 * @param scope - The session's own scope.
 * @returns The model list.
 */
function loadCatalog(scope: Scope.Scope): Effect.Effect<Catalog, T3Unavailable | McpCallFailed, AgentServices> {
  return Effect.gen(
    /**
     * Runs the sign-in and capability read inside the session scope.
     *
     * @returns The model list.
     */
    function* () {
      const t3 = yield* T3Client
      const server = yield* t3.locate
      const session = yield* Scope.extend(t3.signIn(server), scope)
      const connection = yield* t3.connect(session)
      const capabilities = yield* t3.capabilities(connection)
      return buildCatalog(capabilities, yield* modelsMode)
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

/**
 * Waits for the end of standard input, then fails so that a discovery still in
 * progress stops at once.
 *
 * @param state - The agent state.
 * @returns An effect that fails when the input ends.
 */
function untilInputEnds(state: AgentState): Effect.Effect<never, InputEnded> {
  const stopped = new InputEnded({ message: 'Linear\'s worker stopped the agent before T3 Code listed its models.' })
  return Effect.zipRight(Deferred.await(state.inputEnded), stopped)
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
      if (yield* Deferred.isDone(state.inputEnded)) return discoveryFailure(yield* Effect.flip(untilInputEnds(state)))
      const scope = yield* Scope.fork(state.scope, ExecutionStrategy.sequential)
      const loaded = yield* loadCatalog(scope).pipe(
        Effect.timeoutFail({
          duration: LOAD_LIMIT,
          /**
           * Reports T3 taking longer than the worker waits.
           *
           * @returns The failure shown to the user.
           */
          onTimeout: () => new T3NotRunning({ message: 'T3 Code did not answer within ' + String(Duration.toSeconds(LOAD_LIMIT)) + ' seconds.' }),
        }),
        Effect.raceFirst(untilInputEnds(state)),
        Effect.either,
      )
      if (Either.isLeft(loaded)) {
        yield* Scope.close(scope, Exit.void)
        return discoveryFailure(loaded.left)
      }
      const selection = initialSelection(loaded.right)
      const sessionId = 'models-' + randomUUID()
      const open: OpenSession = { _tag: 'discovery', scope, catalog: loaded.right, selection: yield* Ref.make(selection) }
      yield* Ref.update(state.sessions, HashMap.set<string, OpenSession>(sessionId, open))
      return ok({ sessionId, configOptions: discoveryConfigOptions(loaded.right, selection) })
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
      if (kind === 'session') return failure(ErrorCode.internal, NO_SESSIONS_YET)
      if (kind === 'sign-in-probe') return yield* answerSignInProbe(state)
      return yield* answerDiscovery(state)
    },
  )
}

/**
 * Answers `session/set_config_option` with the full config option list after
 * the change, which is what the worker reads back.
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
      if (open.value._tag !== 'discovery') return failure(ErrorCode.invalidParams, 'That session has no settings to change.')
      const current = yield* Ref.get(open.value.selection)
      if (current === undefined) return failure(ErrorCode.invalidParams, 'T3 Code offers no models to choose from.')
      const next = applyConfigChange(open.value.catalog, current, change.value.configId, change.value.value)
      if (Either.isLeft(next)) return failure(ErrorCode.invalidParams, next.left)
      yield* Ref.set(open.value.selection, next.right)
      return ok({ configOptions: configOptions(open.value.catalog, next.right) })
    },
  )
}

/**
 * Answers `session/close`: revokes the session's sign-in, if it holds one,
 * before replying, because the worker stops the process soon after.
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
      if (Option.isSome(open) && open.value._tag === 'discovery') yield* Scope.close(open.value.scope, Exit.void)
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
    case 'session/load':
    case 'session/prompt':
      return Effect.succeed(failure(ErrorCode.internal, NO_SESSIONS_YET))
    default:
      return Effect.succeed(failure(ErrorCode.methodNotFound, 'The method ' + method + ' is not supported by this agent.'))
  }
}

/**
 * Turns a reply into the line written to standard output.
 *
 * @param id - The request being answered.
 * @param reply - The result or error to send.
 * @returns One line of JSON.
 */
function encodeReply(id: RequestId, reply: Reply): string {
  return reply._tag === 'result' ? encodeResult(id, reply.value) : encodeError(id, reply.code, reply.message)
}

/**
 * Handles one message. Notifications, including `session/cancel`, need no
 * answer in this build; every request gets exactly one line back, even when
 * handling it fails unexpectedly.
 *
 * @param state - The agent state.
 * @param message - The parsed message.
 * @param write - Writes one line to the worker.
 * @returns An effect that completes once any answer is written.
 */
function handleMessage(state: AgentState, message: Incoming, write: (line: string) => Effect.Effect<void>): Effect.Effect<void, never, AgentServices> {
  if (message._tag === 'notification') return Effect.void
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
      (reply) => write(encodeReply(message.id, reply)),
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
      const state: AgentState = {
        scope: yield* Effect.scope,
        clientCapabilities: yield* Ref.make<unknown>(undefined),
        sessions: yield* Ref.make(HashMap.empty<string, OpenSession>()),
        inputEnded: yield* Deferred.make<void>(),
      }
      const messages = yield* Queue.unbounded<Option.Option<Incoming>>()
      const reader = yield* input.pipe(
        Stream.splitLines,
        Stream.runForEach(
          /**
           * Parses one line and queues it when it is a message.
           *
           * @param line - One line of input.
           * @returns An effect that completes once the line is queued.
           */
          (line) => {
            const message = parseLine(line)
            return Option.isSome(message) ? Queue.offer(messages, message) : Effect.void
          },
        ),
        Effect.ensuring(Effect.zipRight(Deferred.succeed(state.inputEnded, undefined), Queue.offer(messages, Option.none()))),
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
          (message) => handleMessage(state, message.value, write),
        ),
      )
      yield* Fiber.join(reader)
    },
  ))
}
