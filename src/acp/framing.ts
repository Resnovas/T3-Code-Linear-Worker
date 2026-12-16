/**
 * @file src/acp/framing.ts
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

// ACP runs over newline-delimited JSON-RPC 2.0 on standard input and output:
// one JSON object per line. Lines that are not JSON-RPC are ignored.

/**
 * The JSON-RPC error codes this agent answers with. `signedOut` (-32000) is
 * the code the worker reads as "signed out", so it is used only when T3 Code
 * is not running or refused the sign-in; `sessionNotFound` (-32002) is read
 * as a session that no longer exists, so it is used only for a resumed
 * session whose T3 thread is gone.
 *
 * @example
 * ```ts
 * import { ErrorCode } from './framing.js'
 *
 * ErrorCode.internal // => -32603
 * ```
 */
export const ErrorCode = {
  /** The method does not exist. */
  methodNotFound: -32601,
  /** The parameters are not valid for the method. */
  invalidParams: -32602,
  /** The agent could not do what was asked. */
  internal: -32603,
  /** T3 Code is not running or refused the sign-in. */
  signedOut: -32000,
  /** The T3 thread a resumed session names no longer exists. */
  sessionNotFound: -32002,
} as const

const RequestId = Schema.Union(Schema.Number, Schema.String)

const Request = Schema.Struct({ id: RequestId, method: Schema.String, params: Schema.optional(Schema.Unknown) })
const Notification = Schema.Struct({ method: Schema.String, params: Schema.optional(Schema.Unknown) })
const ErrorAnswer = Schema.Struct({ id: RequestId, error: Schema.Struct({ code: Schema.Number, message: Schema.String }) })
const ResultAnswer = Schema.Struct({ id: RequestId, result: Schema.Unknown })

const decodeRequest = Schema.decodeUnknownOption(Schema.parseJson(Request))
const decodeNotification = Schema.decodeUnknownOption(Schema.parseJson(Notification))
const JsonObject = Schema.parseJson(Schema.Record({ key: Schema.String, value: Schema.Unknown }))

const decodeObject = Schema.decodeUnknownOption(JsonObject)
const decodeErrorAnswer = Schema.decodeUnknownOption(ErrorAnswer)
const decodeResultAnswer = Schema.decodeUnknownOption(ResultAnswer)

/**
 * Reads the worker's answer to a request of the agent's. An object with an
 * `error` is an error answer; one with a `result` key, even a null one, is a
 * result. Schema alone cannot tell a missing `result` from an absent one.
 *
 * @param text - One line of JSON.
 * @returns The answer with its id, or none.
 */
function decodeAnswer(text: string): Option.Option<{ readonly id: RequestId; readonly answer: Answer }> {
  const object = decodeObject(text)
  if (Option.isNone(object)) return Option.none()
  if ('error' in object.value) {
    return Option.map(
      decodeErrorAnswer(object.value),
      /**
       * Keeps the error's code and sentence.
       *
       * @param decoded - The error answer.
       * @returns The id and the answer.
       */
      (decoded) => ({ id: decoded.id, answer: { _tag: 'error', code: decoded.error.code, message: decoded.error.message } }),
    )
  }
  if (!('result' in object.value)) return Option.none()
  return Option.map(
    decodeResultAnswer(object.value),
    /**
     * Keeps the result.
     *
     * @param decoded - The result answer.
     * @returns The id and the answer.
     */
    (decoded) => ({ id: decoded.id, answer: { _tag: 'result', value: decoded.result } }),
  )
}

/**
 * A JSON-RPC request id: the worker numbers its requests.
 *
 * @example
 * ```ts
 * import type { RequestId } from './framing.js'
 *
 * const id: RequestId = 7
 * ```
 */
export type RequestId = typeof RequestId.Type

/**
 * The worker's answer to a request this agent sent, such as
 * `elicitation/create`: a result, or an error with its code.
 *
 * @example
 * ```ts
 * import type { Answer } from './framing.js'
 *
 * const answer: Answer = { _tag: 'result', value: { action: 'cancel' } }
 * ```
 */
export type Answer =
  | { readonly _tag: 'result'; readonly value: unknown }
  | { readonly _tag: 'error'; readonly code: number; readonly message: string }

/**
 * A message from the worker that this agent acts on: a request, which needs
 * an answer, a notification, which does not, or the answer to one of the
 * agent's own requests.
 *
 * @example
 * ```ts
 * import type { Incoming } from './framing.js'
 *
 * const message: Incoming = { _tag: 'request', id: 1, method: 'initialize', params: {} }
 * ```
 */
export type Incoming =
  | { readonly _tag: 'request'; readonly id: RequestId; readonly method: string; readonly params: unknown }
  | { readonly _tag: 'notification'; readonly method: string; readonly params: unknown }
  | { readonly _tag: 'response'; readonly id: RequestId; readonly answer: Answer }

/**
 * Reads one line from standard input. A trailing carriage return is removed;
 * blank lines, text that is not JSON and JSON that is not a request, a
 * notification or an answer give nothing.
 *
 * @example
 * ```ts
 * import { parseLine } from './framing.js'
 *
 * parseLine('{"jsonrpc":"2.0","id":1,"method":"initialize"}\r')
 * // => { _tag: 'Some', value: { _tag: 'request', id: 1, method: 'initialize', params: undefined } }
 * ```
 * @param line - One line, without its newline.
 * @returns The message, or none when the line should be ignored.
 */
export function parseLine(line: string): Option.Option<Incoming> {
  const text = line.replace(/\r$/, '').trim()
  if (text === '') return Option.none()
  const request = decodeRequest(text)
  if (Option.isSome(request)) {
    return Option.some({ _tag: 'request', id: request.value.id, method: request.value.method, params: request.value.params })
  }
  const notification = decodeNotification(text)
  if (Option.isSome(notification)) {
    return Option.some({ _tag: 'notification', method: notification.value.method, params: notification.value.params })
  }
  const answer = decodeAnswer(text)
  return Option.isSome(answer) ? Option.some({ _tag: 'response', id: answer.value.id, answer: answer.value.answer }) : Option.none()
}

/**
 * Writes a successful answer as one line of JSON, without the newline.
 *
 * @example
 * ```ts
 * import { encodeResult } from './framing.js'
 *
 * encodeResult(1, {}) // => '{"jsonrpc":"2.0","id":1,"result":{}}'
 * ```
 * @param id - The request being answered.
 * @param result - The result value.
 * @returns The JSON text.
 */
export function encodeResult(id: RequestId, result: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result })
}

/**
 * Writes an error answer as one line of JSON, without the newline. The message
 * is one plain sentence, because the worker may show it to the user.
 *
 * @example
 * ```ts
 * import { encodeError, ErrorCode } from './framing.js'
 *
 * encodeError(1, ErrorCode.internal, 'T3 Code could not open the thread.')
 * // => '{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"T3 Code could not open the thread."}}'
 * ```
 * @param id - The request being answered.
 * @param code - The JSON-RPC error code.
 * @param message - The sentence explaining the error.
 * @returns The JSON text.
 */
export function encodeError(id: RequestId, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })
}

/**
 * Writes a notification from the agent, such as `session/update`, as one line
 * of JSON, without the newline.
 *
 * @example
 * ```ts
 * import { encodeNotification } from './framing.js'
 *
 * encodeNotification('session/update', { sessionId: 's1' })
 * // => '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1"}}'
 * ```
 * @param method - The JSON-RPC method name, such as `session/update`.
 * @param params - The notification parameters.
 * @returns The JSON text.
 */
export function encodeNotification(method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', method, params })
}

/**
 * Writes a request from the agent to the worker, such as
 * `elicitation/create`, as one line of JSON, without the newline.
 *
 * @example
 * ```ts
 * import { encodeRequest } from './framing.js'
 *
 * encodeRequest('t3-linear-ask-1', 'elicitation/create', { sessionId: 's1' })
 * // => '{"jsonrpc":"2.0","id":"t3-linear-ask-1","method":"elicitation/create","params":{"sessionId":"s1"}}'
 * ```
 * @param id - The id the worker's answer carries back.
 * @param method - The JSON-RPC method name.
 * @param params - The request parameters.
 * @returns The JSON text.
 */
export function encodeRequest(id: RequestId, method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params })
}
