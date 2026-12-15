/**
 * @file tests/src/sign-in.spec.ts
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
import { Chunk, Duration, Effect, Fiber, Option, Redacted, TestClock } from 'effect'
import { locateT3 } from '../../src/locator.js'
import { GRANT_LIMIT, REVOKE_LIMIT, signIn } from '../../src/sign-in.js'
import { type FakeT3, type FakeT3Options, makeFakeT3, makeGate, PAIRING_CODE } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

describe('signIn', () => {
  it.scopedLive('signs in with a pairing code and PKCE, and revokes the token when the scope closes', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const token = yield* Effect.scoped(Effect.gen(function* () {
        const session = yield* signIn(server).pipe(Effect.withConfigProvider(fake.config))
        expect(session.origin).toBe(fake.origin)
        expect(Redacted.isRedacted(session.token)).toBe(true)
        expect(String(session.token)).not.toContain('synthetic-token')
        expect(fake.liveTokens.has(Redacted.value(session.token))).toBe(true)
        return Redacted.value(session.token)
      }))
      expect(fake.liveTokens.has(token)).toBe(false)

      const paths = fake.requests.map((request) => request.path)
      expect(paths).toStrictEqual(['/oauth/mcp/register', '/oauth/mcp/decision', '/oauth/mcp/token', '/oauth/mcp/revoke'])
      const [register, decision, grant, revoke] = fake.requests
      expect(JSON.parse(register?.body ?? '')).toMatchObject({ client_name: 't3-code-linear-worker' })
      expect(JSON.parse(decision?.body ?? '')).toMatchObject({
        authorization: { response_type: 'code', code_challenge_method: 'S256' },
        decision: { _tag: 'pairing-code', access: 'full-access', code: PAIRING_CODE },
      })
      expect(grant?.headers['content-type']).toContain('application/x-www-form-urlencoded')
      expect(new URLSearchParams(grant?.body).get('grant_type')).toBe('authorization_code')
      expect(new URLSearchParams(revoke?.body).get('token')).toBe(token)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('reports a refused step as SignInRefused and issues no token', () =>
    Effect.gen(function* () {
      for (const step of ['register', 'decision', 'token'] as const) {
        const fake = yield* makeFakeT3({ refuse: { step, status: 403 } })
        const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
        const error = yield* Effect.flip(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config))))
        expect(error).toMatchObject({ _tag: 'SignInRefused', step })
        expect(error.message).toContain('status 403')
        expect(fake.liveTokens.size).toBe(0)
      }
    }).pipe(Effect.provide(platform)))

  it.scopedLive('reports a failing t3 command and a missing one', () =>
    Effect.gen(function* () {
      const failing = yield* makeFakeT3({ t3ExitCode: 4 })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(failing.config))
      const failed = yield* Effect.flip(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(failing.config))))
      expect(failed).toMatchObject({ _tag: 'T3CommandFailed', message: 'The t3 command exited with code 4.' })

      const missing = yield* makeFakeT3({ withoutBinary: true })
      const other = yield* locateT3.pipe(Effect.withConfigProvider(missing.config))
      const notFound = yield* Effect.flip(Effect.scoped(signIn(other).pipe(Effect.withConfigProvider(missing.config))))
      expect(notFound._tag).toBe('T3BinaryNotFound')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('reports T3NotRunning when nothing answers at the origin', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const server = { pid: process.pid, port: 9, origin: 'http://127.0.0.1:9', runtimeFile: 'synthetic' }
      const error = yield* Effect.flip(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config))))
      expect(error).toMatchObject({ _tag: 'T3NotRunning' })
      expect(error.message).toContain('did not answer')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('reports answers of the wrong shape, a missing pairing code and a missing authorisation code as SignInRefused', () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<readonly [FakeT3Options, string, string]> = [
        [{ malformed: 'register' }, 'register', 'T3 Code gave an unexpected answer at the register step.'],
        [{ malformed: 'token' }, 'token', 'T3 Code gave an unexpected answer at the token step.'],
        [{ t3Output: 'Pairing created.' }, 'pairing', 'The t3 command did not print a pairing code.'],
        [{ decisionWithoutCode: true }, 'decision', 'T3 Code did not issue an authorisation code.'],
      ]
      for (const [options, step, message] of cases) {
        const fake = yield* makeFakeT3(options)
        const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
        const error = yield* Effect.flip(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config))))
        expect(error).toStrictEqual(expect.objectContaining({ _tag: 'SignInRefused', step, message }))
        expect(fake.liveTokens.size).toBe(0)
      }
    }).pipe(Effect.provide(platform)))

  it.scopedLive('closes the scope within the revoke limit when T3 never answers the revocation', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ hang: ['revoke'] })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      let closing = Number.POSITIVE_INFINITY
      yield* Effect.scoped(Effect.gen(function* () {
        yield* signIn(server).pipe(Effect.withConfigProvider(fake.config))
        // Added after the sign-in, so it runs first when the scope closes:
        // only the closing, not the sign-in before it, is timed.
        yield* Effect.addFinalizer(() => Effect.sync(() => { closing = Date.now() }))
      }))
      const elapsed = Date.now() - closing
      expect(fake.requests.map((request) => request.path)).toContain('/oauth/mcp/revoke')
      expect(elapsed).toBeGreaterThanOrEqual(Duration.toMillis(REVOKE_LIMIT) - 100)
      expect(elapsed).toBeLessThan(Duration.toMillis(REVOKE_LIMIT) + 1500)
    }).pipe(Effect.provide(platform)), 15_000)

  it.scoped('reports a step that T3 does not answer within 10 seconds as T3NotRunning', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ hang: ['register'] })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const fiber = yield* Effect.fork(Effect.flip(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config)))))
      yield* untilRequested(fake, '/oauth/mcp/register')
      yield* TestClock.adjust('11 seconds')
      const error = yield* Fiber.join(fiber)
      expect(error).toStrictEqual(expect.objectContaining({ _tag: 'T3NotRunning', message: 'T3 Code did not answer the register step within 10 seconds.' }))
    }).pipe(Effect.provide(platform)))

  it.scoped('still bounds a token step that T3 never answers', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ hang: ['token'] })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const fiber = yield* Effect.fork(Effect.flip(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config)))))
      yield* untilRequested(fake, '/oauth/mcp/token')
      yield* TestClock.adjust('11 seconds')
      const error = yield* Fiber.join(fiber)
      expect(error).toStrictEqual(expect.objectContaining({ _tag: 'T3NotRunning', message: 'T3 Code did not answer the token step within 10 seconds.' }))
    }).pipe(Effect.provide(platform)))

  it.scoped('waits past GRANT_LIMIT for a slow token answer when nothing stops the sign-in', () =>
    Effect.gen(function* () {
      const gate = makeGate()
      const fake = yield* makeFakeT3({ tokenGate: gate.promise })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const fiber = yield* Effect.fork(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config), Effect.map((session) => Redacted.value(session.token)))))
      yield* untilRequested(fake, '/oauth/mcp/token')
      yield* TestClock.adjust(Duration.sum(GRANT_LIMIT, '1 second'))
      gate.open()
      const token = yield* Fiber.join(fiber)
      expect(token).toBe('synthetic-token-1')
      expect(fake.requests.map((request) => request.path)).toStrictEqual(['/oauth/mcp/register', '/oauth/mcp/decision', '/oauth/mcp/token', '/oauth/mcp/revoke'])
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('waits for a token T3 is already issuing when it is stopped, and revokes it', () =>
    Effect.gen(function* () {
      // T3 issues the token as soon as the request arrives and answers only
      // when the test opens the gate. Stopping the sign-in in between must not
      // lose a token T3 still honours.
      const gate = makeGate()
      const fake = yield* makeFakeT3({ tokenGate: gate.promise })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const fiber = yield* Effect.fork(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config), Effect.andThen(Effect.never))))
      yield* untilRequested(fake, '/oauth/mcp/token')
      expect(fake.issuedTokens).toHaveLength(1)
      const stopping = yield* Effect.fork(Fiber.interrupt(fiber))
      yield* Effect.sleep('100 millis')
      expect(Option.isNone(yield* Fiber.poll(fiber))).toBe(true)
      expect(fake.requests.map((request) => request.path)).not.toContain('/oauth/mcp/revoke')
      gate.open()
      yield* Fiber.join(stopping)
      expect(fake.requests.map((request) => request.path)).toStrictEqual(['/oauth/mcp/register', '/oauth/mcp/decision', '/oauth/mcp/token', '/oauth/mcp/revoke'])
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)))

  it.scoped('stops after GRANT_LIMIT and revokes a token T3 issues later still', () =>
    Effect.gen(function* () {
      const gate = makeGate()
      const fake = yield* makeFakeT3({ tokenGate: gate.promise })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const fiber = yield* Effect.fork(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config), Effect.andThen(Effect.never))))
      yield* untilRequested(fake, '/oauth/mcp/token')
      const sleepsBefore = Chunk.size(yield* TestClock.sleeps())
      const stopping = yield* Effect.fork(Fiber.interrupt(fiber))
      // Moves the test clock only once the stopped sign-in has started its
      // GRANT_LIMIT wait, so the move cannot come before the wait.
      while (Chunk.size(yield* TestClock.sleeps()) === sleepsBefore) yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 10)))
      yield* TestClock.adjust(GRANT_LIMIT)
      yield* Fiber.join(stopping)
      expect(fake.liveTokens.size).toBe(1)
      gate.open()
      yield* until(() => fake.liveTokens.size === 0)
      expect(fake.liveTokens.size).toBe(0)
      expect(fake.requests.map((request) => request.path)).toStrictEqual(['/oauth/mcp/register', '/oauth/mcp/decision', '/oauth/mcp/token', '/oauth/mcp/revoke'])
    }).pipe(Effect.provide(platform)))

  it.scopedLive('stops at once when interrupted before the token request', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ hang: ['decision'] })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const fiber = yield* Effect.fork(Effect.scoped(signIn(server).pipe(Effect.withConfigProvider(fake.config))))
      yield* untilRequested(fake, '/oauth/mcp/decision')
      const started = Date.now()
      yield* Fiber.interrupt(fiber)
      expect(Date.now() - started).toBeLessThan(1000)
      expect(fake.requests.map((request) => request.path)).toStrictEqual(['/oauth/mcp/register', '/oauth/mcp/decision'])
      expect(fake.issuedTokens).toHaveLength(0)
    }).pipe(Effect.provide(platform)))
})

/**
 * Waits, in real time, until the condition holds or five seconds pass; the
 * assertions after it then report what went wrong instead of a test timeout.
 */
const until = (condition: () => boolean): Effect.Effect<void> =>
  Effect.promise(async () => {
    const deadline = Date.now() + 5000
    while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  })

/** Waits, in real time, until the fake has received a request for the path. */
const untilRequested = (fake: FakeT3, path: string): Effect.Effect<void> =>
  until(() => fake.requests.some((request) => request.path === path))
