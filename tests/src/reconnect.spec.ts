/**
 * @file tests/src/reconnect.spec.ts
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
import { ConfigProvider, Duration, Effect, Exit, Scope } from 'effect'
import { McpCallFailed } from '../../src/errors.js'
import { CONNECTION_DROPPED, SESSION_EXPIRED, UNAUTHORISED, UNREACHABLE } from '../../src/mcp.js'
import { isConnectionLost, linkCall, openLink, reconnectDelay, STOPPED_ANSWERING } from '../../src/reconnect.js'
import { listThreads } from '../../src/threads.js'
import { makeFakeT3 } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

// Signing in again: the pauses between tries, which failures are worth a new
// sign-in, and the order in which a closing session revokes its tokens.

describe('reconnectDelay', () => {
  it('doubles from a quarter of a second up to four seconds', () => {
    expect([0, 1, 2, 3, 4, 5, 10].map((attempt) => Duration.toMillis(reconnectDelay(attempt)))).toStrictEqual([250, 500, 1000, 2000, 4000, 4000, 4000])
  })
})

describe('isConnectionLost', () => {
  it('is true only when T3 did not answer, broke the connection, no longer accepts the token or no longer knows the conversation', () => {
    const failed = (code: string | undefined) => new McpCallFailed({ method: 'tools/call', message: 'Synthetic.', ...(code === undefined ? {} : { code }) })
    expect(isConnectionLost(failed(UNREACHABLE))).toBe(true)
    expect(isConnectionLost(failed(UNAUTHORISED))).toBe(true)
    expect(isConnectionLost(failed(CONNECTION_DROPPED))).toBe(true)
    expect(isConnectionLost(failed(SESSION_EXPIRED))).toBe(true)
    expect(isConnectionLost(failed('thread_not_found'))).toBe(false)
    expect(isConnectionLost(failed(STOPPED_ANSWERING))).toBe(false)
    expect(isConnectionLost(failed(undefined))).toBe(false)
  })
})

describe('closing a session that signed in again', () => {
  it.scopedLive('closes what the session added later before revoking the newer token, and signs in no more once it closed', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      yield* Effect.gen(function* () {
        const session = yield* Scope.make()
        const link = yield* openLink(session, yield* Effect.makeSemaphore(1))
        let liveWhenClosed = -1
        // Added after the link opened and before it signs in again, as the fibers of a session's prompts are.
        yield* Scope.addFinalizer(session, Effect.sync(() => {
          liveWhenClosed = fake.liveTokens.size
        }))
        fake.liveTokens.clear()
        yield* linkCall(link, listThreads('project-demo', '', undefined))
        expect(fake.issuedTokens).toHaveLength(2)
        yield* Scope.close(session, Exit.void)
        expect(liveWhenClosed).toBe(1)
        expect(fake.liveTokens.size).toBe(0)
        // A call that outlives the session, as an answer sent in the background can, does not sign in again.
        const late = yield* Effect.flip(linkCall(link, listThreads('project-demo', '', undefined)))
        expect(late.code).toBe(UNAUTHORISED)
        expect(fake.issuedTokens).toHaveLength(2)
      }).pipe(Effect.withConfigProvider(ConfigProvider.orElse(ConfigProvider.fromMap(new Map([['T3_LINEAR_RECONNECT_SECONDS', '1']])), () => fake.config)))
    }).pipe(Effect.provide(platform)), 20_000)
})
