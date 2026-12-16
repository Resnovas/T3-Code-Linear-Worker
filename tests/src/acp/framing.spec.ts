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
import { encodeError, encodeNotification, encodeResult, ErrorCode, parseLine } from '../../../src/acp/framing.js'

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
