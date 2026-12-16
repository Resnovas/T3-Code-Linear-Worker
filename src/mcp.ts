/**
 * @file src/mcp.ts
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

import { HttpClient, HttpClientRequest } from '@effect/platform'
import { Effect, Option, Ref, Schema } from 'effect'
import { Capabilities } from './capabilities.js'
import { McpCallFailed } from './errors.js'
import type { T3Session } from './sign-in.js'
import { CLIENT_NAME, VERSION } from './version.js'

/** The MCP protocol revision this program speaks; T3 accepted it in the recorded sign-in. */
const PROTOCOL_VERSION = '2025-06-18'

/**
 * The code of a failure where T3 Code could not be reached at all, which reads
 * as T3 not running rather than as a refusal.
 *
 * @example
 * ```ts
 * import { UNREACHABLE } from './mcp.js'
 *
 * UNREACHABLE // => 'bridge_unreachable'
 * ```
 */
export const UNREACHABLE = 'bridge_unreachable'

/**
 * The code of a failure where T3 Code no longer accepted the sign-in.
 *
 * @example
 * ```ts
 * import { UNAUTHORISED } from './mcp.js'
 *
 * UNAUTHORISED // => 'bridge_unauthorised'
 * ```
 */
export const UNAUTHORISED = 'bridge_unauthorised'

/**
 * The code of a failure where the connection to T3 Code broke after the
 * request may have reached it, so T3 may have acted on it.
 *
 * @example
 * ```ts
 * import { CONNECTION_DROPPED } from './mcp.js'
 *
 * CONNECTION_DROPPED // => 'bridge_connection_dropped'
 * ```
 */
export const CONNECTION_DROPPED = 'bridge_connection_dropped'

/**
 * The code of a failure where T3 Code no longer knew the MCP conversation,
 * as after a restart on the same port. T3 refuses the request before acting
 * on it.
 *
 * @example
 * ```ts
 * import { SESSION_EXPIRED } from './mcp.js'
 *
 * SESSION_EXPIRED // => 'bridge_session_expired'
 * ```
 */
export const SESSION_EXPIRED = 'bridge_session_expired'

/** The system error codes of a connection that was never made, so nothing reached T3. */
const NEVER_CONNECTED: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'EAI_AGAIN'])

/**
 * Tells a request that never reached T3 Code apart from one whose connection
 * broke later: a refused connection gives {@link UNREACHABLE}, anything else
 * {@link CONNECTION_DROPPED}.
 *
 * @example
 * ```ts
 * import { connectionCode } from './mcp.js'
 *
 * connectionCode(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })) // => 'bridge_unreachable'
 * connectionCode(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })) // => 'bridge_connection_dropped'
 * ```
 * @param cause - The transport error.
 * @returns The failure code.
 */
export function connectionCode(cause: unknown): string {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined
  return typeof code === 'string' && NEVER_CONNECTED.has(code) ? UNREACHABLE : CONNECTION_DROPPED
}

const JsonRpcSuccess = Schema.Struct({ id: Schema.Union(Schema.Number, Schema.String), result: Schema.Unknown })
const JsonRpcFailure = Schema.Struct({
  id: Schema.NullOr(Schema.Union(Schema.Number, Schema.String)),
  error: Schema.Struct({ code: Schema.Number, message: Schema.String }),
})
// The failure shape is tried first: a struct with an `unknown` result would also accept an error answer.
const decodeJsonRpc = Schema.decodeUnknownOption(Schema.parseJson(Schema.Union(JsonRpcFailure, JsonRpcSuccess)))

const ToolResult = Schema.Struct({
  structuredContent: Schema.optional(Schema.Unknown),
  content: Schema.optional(Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }))),
  isError: Schema.optional(Schema.Boolean),
})

/** The JSON text T3 puts in a failed tool result: its tagged error with a code and a sentence. */
const ToolFailure = Schema.parseJson(Schema.Struct({ code: Schema.String, message: Schema.String }))
const decodeToolFailure = Schema.decodeUnknownOption(ToolFailure)

/**
 * One project as `t3_project_list` and `t3_project_create` describe it.
 *
 * @example
 * ```ts
 * import { Schema } from 'effect'
 * import { ProjectRecord } from './mcp.js'
 *
 * Schema.decodeUnknownSync(ProjectRecord)({ id: 'p1', workspaceRoot: '/h/src/example' }).id // => 'p1'
 * ```
 */
export const ProjectRecord = Schema.Struct({
  id: Schema.String,
  title: Schema.optional(Schema.String),
  workspaceRoot: Schema.String,
  archivedAt: Schema.optional(Schema.NullOr(Schema.String)),
})

const ProjectPage = Schema.Struct({
  projects: Schema.Array(ProjectRecord),
  nextCursor: Schema.optional(Schema.NullOr(Schema.Union(Schema.String, Schema.Number))),
})

/**
 * An initialised MCP conversation with T3 Code over streamable HTTP.
 *
 * @example
 * ```ts
 * import type { McpConnection } from './mcp.js'
 *
 * const describe = (connection: McpConnection) => connection.session.origin
 * ```
 */
export interface McpConnection {
  /** The signed-in session whose token authorises every call. */
  readonly session: T3Session
  /** The `Mcp-Session-Id` T3 assigned on `initialize`, sent with every later call. */
  readonly sessionId: Ref.Ref<Option.Option<string>>
  /** The next JSON-RPC request id. */
  readonly nextId: Ref.Ref<number>
}

/**
 * Splits a server-sent event stream into the data of each event, joining the
 * `data:` lines of one event with newlines.
 *
 * @example
 * ```ts
 * import { eventData } from './mcp.js'
 *
 * eventData('event: message\ndata: {"id":1}\n\n') // => ['{"id":1}']
 * ```
 * @param body - The response body.
 * @returns The data of each event, in order.
 */
export function eventData(body: string): ReadonlyArray<string> {
  const events: Array<string> = []
  let lines: Array<string> = []
  for (const raw of body.replaceAll('\r', '').split('\n')) {
    if (raw === '') {
      if (lines.length > 0) events.push(lines.join('\n'))
      lines = []
    } else if (raw.startsWith('data:')) {
      lines.push(raw.slice(raw.startsWith('data: ') ? 6 : 5))
    }
  }
  if (lines.length > 0) events.push(lines.join('\n'))
  return events
}

/**
 * Finds the JSON-RPC answer to one request in a response body, which T3 sends
 * either as plain JSON or as a server-sent event stream.
 *
 * @example
 * ```ts
 * import { findAnswer } from './mcp.js'
 *
 * findAnswer('application/json', '{"jsonrpc":"2.0","id":1,"result":{}}', 1) // => { _tag: 'Some', value: { _tag: 'result', value: {} } }
 * ```
 * @param contentType - The response's content type.
 * @param body - The response body.
 * @param id - The request id to match.
 * @returns The result or the error message, or none when the body holds no answer to this request.
 */
export function findAnswer(
  contentType: string,
  body: string,
  id: number,
): Option.Option<{ readonly _tag: 'result'; readonly value: unknown } | { readonly _tag: 'error'; readonly value: string }> {
  const candidates = contentType.includes('text/event-stream') ? eventData(body) : [body]
  for (const candidate of candidates) {
    const message = decodeJsonRpc(candidate)
    if (Option.isNone(message) || message.value.id !== id) continue
    return Option.some('error' in message.value
      ? { _tag: 'error', value: message.value.error.message }
      : { _tag: 'result', value: message.value.result })
  }
  return Option.none()
}

/**
 * Posts one JSON-RPC message to `{origin}/mcp`. No `Origin` header is sent: the
 * Node HTTP client adds none, and T3 treats a request with one as a browser.
 *
 * @param connection - The MCP conversation.
 * @param body - The JSON-RPC message.
 * @returns The response's content type and body text.
 */
function post(connection: McpConnection, body: Readonly<Record<string, unknown>>): Effect.Effect<{ readonly contentType: string; readonly text: string }, McpCallFailed, HttpClient.HttpClient> {
  const method = typeof body['method'] === 'string' ? body['method'] : 'request'
  return Effect.gen(
    /**
     * Sends the request, keeps the session id T3 assigns and reads the body.
     *
     * @returns The content type and body text.
     */
    function* () {
      const client = yield* HttpClient.HttpClient
      const sessionId = yield* Ref.get(connection.sessionId)
      let request = HttpClientRequest.post(connection.session.origin + '/mcp').pipe(
        HttpClientRequest.setHeader('Accept', 'application/json, text/event-stream'),
        HttpClientRequest.bearerToken(connection.session.token),
        HttpClientRequest.bodyUnsafeJson(body),
      )
      if (Option.isSome(sessionId)) request = HttpClientRequest.setHeader(request, 'Mcp-Session-Id', sessionId.value)
      const response = yield* client.execute(request)
      if (response.status < 200 || response.status > 299) {
        // T3 answers 404 for a conversation id it no longer knows, and acts on nothing.
        const code = response.status === 401 ? UNAUTHORISED : response.status === 404 && Option.isSome(sessionId) ? SESSION_EXPIRED : undefined
        return yield* new McpCallFailed({ method, message: 'T3 Code answered the MCP call ' + method + ' with status ' + String(response.status) + '.', ...(code === undefined ? {} : { code }) })
      }
      const assigned = response.headers['mcp-session-id']
      if (assigned !== undefined && assigned !== '') yield* Ref.set(connection.sessionId, Option.some(assigned))
      return { contentType: response.headers['content-type'] ?? '', text: yield* response.text }
    },
  ).pipe(
    Effect.catchTags({
      /**
       * Reports a server that could not be reached, or whose connection broke
       * before it answered.
       *
       * @param error - The transport failure.
       * @returns The failure shown to the user.
       */
      RequestError: (error) => new McpCallFailed({ method, code: connectionCode(error.cause), message: 'T3 Code did not answer the MCP call ' + method + '.' }),
      /**
       * Reports a body that could not be read.
       *
       * @returns The failure shown to the user.
       */
      ResponseError: () => new McpCallFailed({ method, message: 'The answer to the MCP call ' + method + ' could not be read.' }),
    }),
    Effect.timeoutFail({
      duration: '20 seconds',
      /**
       * Reports a call that took too long.
       *
       * @returns The failure shown to the user.
       */
      onTimeout: () => new McpCallFailed({ method, message: 'T3 Code did not answer the MCP call ' + method + ' within 20 seconds.' }),
    }),
  )
}

/**
 * Sends a JSON-RPC request and returns its result.
 *
 * @param connection - The MCP conversation.
 * @param method - The JSON-RPC method.
 * @param params - The method's parameters.
 * @returns The result value.
 */
function request(connection: McpConnection, method: string, params: unknown): Effect.Effect<unknown, McpCallFailed, HttpClient.HttpClient> {
  return Effect.gen(
    /**
     * Numbers the request, posts it and picks out its answer.
     *
     * @returns The result value.
     */
    function* () {
      const id = yield* Ref.getAndUpdate(connection.nextId, increment)
      const response = yield* post(connection, { jsonrpc: '2.0', id, method, params })
      const answer = findAnswer(response.contentType, response.text, id)
      if (Option.isNone(answer)) return yield* new McpCallFailed({ method, message: 'T3 Code gave no answer to the MCP call ' + method + '.' })
      if (answer.value._tag === 'error') {
        return yield* new McpCallFailed({ method, message: 'T3 Code refused the MCP call ' + method + ': ' + answer.value.value })
      }
      return answer.value.value
    },
  )
}

/**
 * Adds one to a request counter.
 *
 * @param value - The current counter.
 * @returns The next counter.
 */
function increment(value: number): number {
  return value + 1
}

/**
 * Opens an MCP conversation: `initialize`, then the `notifications/initialized`
 * notification.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { connectMcp } from './mcp.js'
 * import type { T3Session } from './sign-in.js'
 *
 * const open = (session: T3Session) => connectMcp(session)
 * ```
 * @param session - The signed-in session.
 * @returns The initialised conversation.
 */
export function connectMcp(session: T3Session): Effect.Effect<McpConnection, McpCallFailed, HttpClient.HttpClient> {
  return Effect.gen(
    /**
     * Creates the conversation state and runs the handshake.
     *
     * @returns The conversation.
     */
    function* () {
      const connection: McpConnection = { session, sessionId: yield* Ref.make(Option.none<string>()), nextId: yield* Ref.make(1) }
      yield* request(connection, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: CLIENT_NAME, version: VERSION },
      })
      yield* post(connection, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
      return connection
    },
  )
}

/**
 * Calls one T3 tool and returns its structured answer, which T3 gives either as
 * `structuredContent` or as JSON in the first text content block.
 *
 * @example
 * ```ts
 * import { callTool, type McpConnection } from './mcp.js'
 *
 * const capabilities = (connection: McpConnection) => callTool(connection, 'orchestrator_capabilities', {})
 * ```
 * @param connection - The MCP conversation.
 * @param name - The T3 tool to call, such as `orchestrator_capabilities`.
 * @param args - The tool arguments.
 * @returns The tool's structured answer.
 */
export function callTool(connection: McpConnection, name: string, args: Readonly<Record<string, unknown>>): Effect.Effect<unknown, McpCallFailed, HttpClient.HttpClient> {
  return Effect.gen(
    /**
     * Calls the tool and unwraps its result.
     *
     * @returns The structured answer.
     */
    function* () {
      const raw = yield* request(connection, 'tools/call', { name, arguments: args })
      const failed = new McpCallFailed({ method: name, message: 'T3 Code gave an unexpected answer to the tool ' + name + '.' })
      const result = yield* Schema.decodeUnknown(ToolResult)(raw).pipe(Effect.orElseFail(
        /**
         * Reports a result of the wrong shape.
         *
         * @returns The failure shown to the user.
         */
        () => failed,
      ))
      if (result.isError === true) return yield* toolFailure(name, result.content?.[0]?.text)
      if (result.structuredContent !== undefined) return result.structuredContent
      const text = result.content?.[0]?.text
      if (text === undefined) return yield* failed
      return yield* Schema.decodeUnknown(Schema.parseJson())(text).pipe(Effect.orElseFail(
        /**
         * Reports text content that is not JSON.
         *
         * @returns The failure shown to the user.
         */
        () => failed,
      ))
    },
  )
}

/**
 * Turns a failed tool result into a failure that keeps T3's error code and
 * sentence, so a caller can tell a missing thread from any other refusal. Text
 * that is not T3's tagged error JSON gives a plain sentence without a code.
 *
 * @example
 * ```ts
 * import { toolFailure } from './mcp.js'
 *
 * toolFailure('t3_thread_send', '{"code":"thread_not_found","message":"Thread t1 was not found."}').code // => 'thread_not_found'
 * ```
 * @param name - The tool that failed.
 * @param text - The first text content block of the failed result, if any.
 * @returns The failure, with T3's code when it gave one.
 */
export function toolFailure(name: string, text: string | undefined): McpCallFailed {
  const failure = text === undefined ? Option.none() : decodeToolFailure(text)
  if (Option.isNone(failure)) return new McpCallFailed({ method: name, message: 'T3 Code reported an error from the tool ' + name + '.' })
  const sentence = failure.value.message.trim()
  const ending = /[.!?]$/.test(sentence) ? '' : '.'
  return new McpCallFailed({ method: name, code: failure.value.code, message: 'T3 Code refused the tool ' + name + ': ' + sentence + ending })
}

/**
 * Reads T3's providers and models through the `orchestrator_capabilities` tool.
 *
 * @example
 * ```ts
 * import { readCapabilities, type McpConnection } from './mcp.js'
 *
 * const models = (connection: McpConnection) => readCapabilities(connection)
 * ```
 * @param connection - The MCP conversation.
 * @returns The decoded capabilities.
 */
export function readCapabilities(connection: McpConnection): Effect.Effect<Capabilities, McpCallFailed, HttpClient.HttpClient> {
  return callTool(connection, 'orchestrator_capabilities', {}).pipe(
    Effect.flatMap(Schema.decodeUnknown(Capabilities)),
    Effect.catchTag('ParseError',
      /**
       * Reports capabilities of the wrong shape.
       *
       * @returns The failure shown to the user.
       */
      () => new McpCallFailed({ method: 'orchestrator_capabilities', message: 'T3 Code described its models in a shape this program does not understand.' }),
    ),
  )
}

/**
 * One T3 project, as `doctor` needs it.
 *
 * @example
 * ```ts
 * import type { T3Project } from './mcp.js'
 *
 * const project: T3Project = { id: 'p1', title: 'Example', workspaceRoot: '/h/src/example', archived: false }
 * ```
 */
export interface T3Project {
  /** T3's project id, which keys per-project settings. */
  readonly id: string
  /** The project's title, when it has one. */
  readonly title: string | undefined
  /** The folder the project works in. */
  readonly workspaceRoot: string
  /** Whether the project is archived; T3 still lists archived projects. */
  readonly archived: boolean
}

/**
 * Lists every T3 project through the `t3_project_list` tool, following T3's pages.
 *
 * @example
 * ```ts
 * import { listProjects, type McpConnection } from './mcp.js'
 *
 * const projects = (connection: McpConnection) => listProjects(connection)
 * ```
 * @param connection - The MCP conversation.
 * @returns The projects, in T3 order.
 */
export function listProjects(connection: McpConnection): Effect.Effect<ReadonlyArray<T3Project>, McpCallFailed, HttpClient.HttpClient> {
  return Effect.gen(
    /**
     * Requests pages until T3 gives no next cursor, with a page limit as a guard.
     *
     * @returns The projects.
     */
    function* () {
      const projects: Array<T3Project> = []
      let cursor: string | number | undefined
      for (let page = 0; page < 50; page += 1) {
        const raw = yield* callTool(connection, 't3_project_list', cursor === undefined ? { limit: 100 } : { limit: 100, cursor })
        const decoded = yield* Schema.decodeUnknown(ProjectPage)(raw).pipe(Effect.orElseFail(
          /**
           * Reports a page of the wrong shape.
           *
           * @returns The failure shown to the user.
           */
          () => new McpCallFailed({ method: 't3_project_list', message: 'T3 Code listed its projects in a shape this program does not understand.' }),
        ))
        for (const project of decoded.projects) projects.push(toProject(project))
        if (decoded.nextCursor === undefined || decoded.nextCursor === null) break
        cursor = decoded.nextCursor
      }
      return projects
    },
  )
}

/**
 * Turns a decoded project record into the shape this program uses.
 *
 * @example
 * ```ts
 * import { toProject } from './mcp.js'
 *
 * toProject({ id: 'p1', workspaceRoot: '/h/src/example', archivedAt: null }).archived // => false
 * ```
 * @param record - The project as T3 described it.
 * @returns The fields this program uses.
 */
export function toProject(record: typeof ProjectRecord.Type): T3Project {
  return { id: record.id, title: record.title, workspaceRoot: record.workspaceRoot, archived: record.archivedAt !== undefined && record.archivedAt !== null }
}
