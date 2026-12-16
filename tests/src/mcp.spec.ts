/**
 * @file tests/src/mcp.spec.ts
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
import { Effect, Fiber, Option, Redacted, TestClock } from 'effect'
import { locateT3 } from '../../src/locator.js'
import { callTool, CONNECTION_DROPPED, connectionCode, connectMcp, eventData, findAnswer, listProjects, readCapabilities, SESSION_EXPIRED, toolFailure, UNREACHABLE } from '../../src/mcp.js'
import { signIn } from '../../src/sign-in.js'
import { CLIENT_NAME, VERSION } from '../../src/version.js'
import { type FakeT3Options, makeFakeT3 } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

describe('eventData', () => {
  it('collects the data lines of each server-sent event', () => {
    expect(eventData('event: message\r\ndata: {"a":1}\r\n\r\ndata:{"b":\ndata: 2}\n\n: comment\ndata: tail')).toStrictEqual([
      '{"a":1}',
      '{"b":\n2}',
      'tail',
    ])
    expect(eventData('')).toStrictEqual([])
  })
})

describe('connectionCode', () => {
  it('tells a connection that was never made apart from one that broke after the request may have arrived', () => {
    const failure = (code: unknown) => Object.assign(new Error('Synthetic.'), { code })
    expect(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'EAI_AGAIN'].map((code) => connectionCode(failure(code)))).toStrictEqual(Array(6).fill(UNREACHABLE))
    expect(connectionCode(failure('ECONNRESET'))).toBe(CONNECTION_DROPPED)
    expect(connectionCode(failure(7))).toBe(CONNECTION_DROPPED)
    expect(connectionCode(new Error('Synthetic.'))).toBe(CONNECTION_DROPPED)
    expect(connectionCode(undefined)).toBe(CONNECTION_DROPPED)
  })
})

describe('findAnswer', () => {
  it('finds the answer with the right id in JSON or event streams', () => {
    expect(findAnswer('application/json', '{"jsonrpc":"2.0","id":2,"result":{"ok":1}}', 2)).toStrictEqual(Option.some({ _tag: 'result', value: { ok: 1 } }))
    expect(findAnswer('application/json', '{"jsonrpc":"2.0","id":3,"result":{}}', 2)).toStrictEqual(Option.none())
    const stream = 'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: {"jsonrpc":"2.0","id":5,"error":{"code":-1,"message":"No."}}\n\n'
    expect(findAnswer('text/event-stream; charset=utf-8', stream, 5)).toStrictEqual(Option.some({ _tag: 'error', value: 'No.' }))
    expect(findAnswer('application/json', 'not json', 1)).toStrictEqual(Option.none())
  })
})

/** Signs in to a fake T3 and opens an MCP connection, inside the test's scope. */
const connected = (options: FakeT3Options = {}) =>
  Effect.gen(function* () {
    const fake = yield* makeFakeT3(options)
    const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
    const session = yield* signIn(server).pipe(Effect.withConfigProvider(fake.config))
    return { fake, session, connection: yield* connectMcp(session) }
  })

describe('MCP client', () => {
  it.scopedLive('initialises, keeps the MCP session id and sends no Origin header', () =>
    Effect.gen(function* () {
      const { fake, connection, session } = yield* connected()
      const capabilities = yield* readCapabilities(connection)
      expect(capabilities.providers.map((provider) => provider.providerInstanceId)).toStrictEqual(['alpha', 'beta', 'gamma', 'delta'])
      const mcp = fake.requests.filter((request) => request.path === '/mcp')
      expect(mcp.length).toBe(3)
      for (const request of mcp) {
        expect(request.headers.origin).toBeUndefined()
        expect(request.headers.authorization).toBe('Bearer ' + Redacted.value(session.token))
        expect(request.headers.accept).toBe('application/json, text/event-stream')
      }
      expect(JSON.parse(mcp[0]?.body ?? '')).toMatchObject({ method: 'initialize', params: { clientInfo: { name: CLIENT_NAME, version: VERSION } } })
      expect(mcp[0]?.headers['mcp-session-id']).toBeUndefined()
      expect(mcp[1]?.headers['mcp-session-id']).toBe('mcp-session-1')
      expect(JSON.parse(mcp[1]?.body ?? '')).toMatchObject({ method: 'notifications/initialized' })
      expect(JSON.parse(mcp[2]?.body ?? '')).toMatchObject({ id: 2, method: 'tools/call', params: { name: 'orchestrator_capabilities' } })
    }).pipe(Effect.provide(platform)))

  it.scopedLive('reads answers sent as server-sent events and pages through projects', () =>
    Effect.gen(function* () {
      const { fake, connection } = yield* connected({ eventStream: true })
      const projects = yield* listProjects(connection)
      expect(projects.map((project) => project.id)).toStrictEqual(['project-one', 'project-two', 'project-three'])
      expect(projects.map((project) => project.workspaceRoot)).toStrictEqual(['src/project-one', 'elsewhere/project-two', 'src/project-three'].map(fake.projectFolder))
    }).pipe(Effect.provide(platform)))

  it.scopedLive('turns tool failures and odd answers into McpCallFailed', () =>
    Effect.gen(function* () {
      const { connection } = yield* connected()
      expect((yield* Effect.flip(callTool(connection, 'synthetic_failing_tool', {}))).message).toBe('T3 Code reported an error from the tool synthetic_failing_tool.')
      expect((yield* Effect.flip(callTool(connection, 'synthetic_empty_tool', {}))).message).toContain('unexpected answer')
      expect((yield* Effect.flip(callTool(connection, 'synthetic_odd_tool', {}))).message).toContain('unexpected answer')
      expect((yield* Effect.flip(callTool(connection, 'no_such_tool', {}))).message).toBe('T3 Code refused the MCP call tools/call: no such method')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('refuses capabilities in a shape it does not understand', () =>
    Effect.gen(function* () {
      const { connection } = yield* connected({ capabilities: { providers: 'none' } })
      const error = yield* Effect.flip(readCapabilities(connection))
      expect(error.message).toBe('T3 Code described its models in a shape this program does not understand.')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('fails when the token is no longer accepted or nothing answers', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const refused = yield* Effect.flip(connectMcp({ origin: fake.origin, token: Redacted.make('synthetic-unknown') }))
      expect(refused.message).toBe('T3 Code answered the MCP call initialize with status 401.')
      const silent = yield* Effect.flip(connectMcp({ origin: 'http://127.0.0.1:9', token: Redacted.make('synthetic-unknown') }))
      expect(silent.message).toBe('T3 Code did not answer the MCP call initialize.')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('tells a conversation T3 no longer knows, and a refused connection, by their codes', () =>
    Effect.gen(function* () {
      const { connection, fake } = yield* connected()
      fake.forgetConversations()
      expect((yield* Effect.flip(callTool(connection, 'orchestrator_capabilities', {}))).code).toBe(SESSION_EXPIRED)
      const silent = yield* Effect.flip(connectMcp({ origin: 'http://127.0.0.1:9', token: Redacted.make('synthetic-unknown') }))
      expect(silent.code).toBe(UNREACHABLE)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('fails when an answer is cut off half way', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ brokenMcpBody: true })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const session = yield* signIn(server).pipe(Effect.withConfigProvider(fake.config))
      const error = yield* Effect.flip(connectMcp(session))
      expect(error).toStrictEqual(expect.objectContaining({ _tag: 'McpCallFailed', message: 'The answer to the MCP call initialize could not be read.' }))
    }).pipe(Effect.provide(platform)))

  it.scoped('gives up on a call that T3 does not answer within 20 seconds', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ mcpDelayMs: 60_000 })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(fake.config))
      const session = yield* signIn(server).pipe(Effect.withConfigProvider(fake.config))
      const fiber = yield* Effect.fork(Effect.flip(connectMcp(session)))
      yield* Effect.promise(async () => {
        while (!fake.requests.some((request) => request.path === '/mcp')) await new Promise((resolve) => setTimeout(resolve, 10))
      })
      yield* TestClock.adjust('21 seconds')
      const error = yield* Fiber.join(fiber)
      expect(error.message).toBe('T3 Code did not answer the MCP call initialize within 20 seconds.')
    }).pipe(Effect.provide(platform)))
})

describe('toolFailure', () => {
  it('keeps T3\'s code and sentence, and gives a plain sentence for anything else', () => {
    const missing = toolFailure('t3_thread_read', '{"code":"thread_not_found","message":"Thread thr-synthetic was not found"}')
    expect([missing.code, missing.message]).toStrictEqual(['thread_not_found', 'T3 Code refused the tool t3_thread_read: Thread thr-synthetic was not found.'])
    expect(toolFailure('t3_thread_read', '{"code":"invalid_request","message":"No. "}').message).toBe('T3 Code refused the tool t3_thread_read: No.')
    const plain = toolFailure('t3_thread_read', 'Something broke')
    expect([plain.code, plain.message]).toStrictEqual([undefined, 'T3 Code reported an error from the tool t3_thread_read.'])
    expect(toolFailure('t3_thread_read', undefined).code).toBeUndefined()
  })
})
