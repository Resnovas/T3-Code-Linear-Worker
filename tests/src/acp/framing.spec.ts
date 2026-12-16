/**
 * @file tests/src/acp/framing.spec.ts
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

import { describe, expect, it } from '@effect/vitest'
import { Option } from 'effect'
import { encodeError, encodeNotification, encodeRequest, encodeResult, ErrorCode, parseLine } from '../../../src/acp/framing.js'

describe('parseLine', () => {
  it('reads a request and strips a trailing carriage return', () => {
    const parsed = parseLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"a":1}}\r')
    expect(parsed).toStrictEqual(Option.some({ _tag: 'request', id: 1, method: 'initialize', params: { a: 1 } }))
  })

  it('reads a notification, which has no id', () => {
    const parsed = parseLine('{"jsonrpc":"2.0","method":"session/cancel"}')
    expect(parsed).toStrictEqual(Option.some({ _tag: 'notification', method: 'session/cancel', params: undefined }))
  })

  it('accepts string ids', () => {
    expect(Option.getOrThrow(parseLine('{"id":"a-1","method":"x"}'))).toMatchObject({ _tag: 'request', id: 'a-1' })
  })

  it('ignores blank lines, non-JSON lines and JSON without a method', () => {
    expect(parseLine('')).toStrictEqual(Option.none())
    expect(parseLine('   \r')).toStrictEqual(Option.none())
    expect(parseLine('Debugger attached.')).toStrictEqual(Option.none())
    expect(parseLine('{"id":1}')).toStrictEqual(Option.none())
    expect(parseLine('[1,2]')).toStrictEqual(Option.none())
  })
})

describe('encoding', () => {
  it('writes results and errors as single-line JSON-RPC', () => {
    expect(encodeResult(3, { ok: true })).toBe('{"jsonrpc":"2.0","id":3,"result":{"ok":true}}')
    expect(encodeError('x', ErrorCode.internal, 'No.')).toBe('{"jsonrpc":"2.0","id":"x","error":{"code":-32603,"message":"No."}}')
  })
})

describe('encodeNotification', () => {
  it('writes one line of JSON with no id', () => {
    expect(encodeNotification('session/update', { sessionId: 's1' })).toBe('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1"}}')
    expect(ErrorCode.sessionNotFound).toBe(-32002)
  })
})

describe('answers to the agent\'s own requests', () => {
  it('reads a result, even a null one, and an error with its code', () => {
    expect(parseLine('{"jsonrpc":"2.0","id":"t3-linear-ask-1","result":{"action":"cancel"}}')).toStrictEqual(
      Option.some({ _tag: 'response', id: 't3-linear-ask-1', answer: { _tag: 'result', value: { action: 'cancel' } } }),
    )
    expect(parseLine('{"id":2,"result":null}')).toStrictEqual(Option.some({ _tag: 'response', id: 2, answer: { _tag: 'result', value: null } }))
    expect(parseLine('{"id":3,"error":{"code":-32602,"message":"Only forms of choice and free-text fields are supported"}}')).toStrictEqual(
      Option.some({ _tag: 'response', id: 3, answer: { _tag: 'error', code: -32602, message: 'Only forms of choice and free-text fields are supported' } }),
    )
  })

  it('ignores an answer without an id or with a malformed error', () => {
    expect(parseLine('{"result":{}}')).toStrictEqual(Option.none())
    expect(parseLine('{"id":3,"error":"no"}')).toStrictEqual(Option.none())
  })

  it('writes the agent\'s request as one line', () => {
    expect(encodeRequest('t3-linear-ask-1', 'elicitation/create', { sessionId: 's1' })).toBe('{"jsonrpc":"2.0","id":"t3-linear-ask-1","method":"elicitation/create","params":{"sessionId":"s1"}}')
  })
})
