/**
 * @file tests/src/acp/agent.spec.ts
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

import { NodeContext } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { type ConfigProvider, Duration, Effect, Fiber, Layer, Option, Queue, Stream } from 'effect'
import { join } from 'node:path'
import { runAgent } from '../../../src/acp/agent.js'
import { T3NotRunning } from '../../../src/errors.js'
import { GRANT_LIMIT, REVOKE_LIMIT } from '../../../src/sign-in.js'
import { T3Client } from '../../../src/t3-client.js'
import { type FakeT3, makeEmptyHomes, makeFakeT3, makeGate } from '../../support/fake-t3.js'
import { platform } from '../../support/platform.js'

/** Phrases the Linear worker reads as "signed out"; the agent must never send them. */
const FORBIDDEN = ['session not found', 'unknown session', 'authentication required', 'unauthenticated', 'not logged in']

interface Answer {
  readonly id: number | string
  readonly result?: Record<string, unknown>
  readonly error?: { readonly code: number; readonly message: string }
}

type Message = string | { readonly id?: number; readonly [key: string]: unknown }

/**
 * Replays a conversation into the agent the way the worker sends it, with
 * Windows line endings, and collects the answers. `react` sees each answer as
 * it is written and returns the next messages to send; standard input ends
 * once every request has been answered.
 */
const converse = (
  config: ConfigProvider.ConfigProvider,
  opening: ReadonlyArray<Message>,
  react: (answer: Answer, answers: ReadonlyArray<Answer>) => ReadonlyArray<Message> = () => [],
) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Option.Option<string>>()
    const answers: Array<Answer> = []
    let pending = 0
    const send = (message: Message) => {
      if (typeof message !== 'string' && message.id !== undefined) pending += 1
      Queue.unsafeOffer(queue, Option.some(typeof message === 'string' ? message + '\n' : JSON.stringify(message) + '\r\n'))
    }
    for (const message of opening) send(message)
    if (pending === 0) Queue.unsafeOffer(queue, Option.none())
    const input = Stream.fromQueue(queue).pipe(Stream.takeWhile(Option.isSome), Stream.map((line) => line.value))
    yield* runAgent(input, (line) =>
      Effect.sync(() => {
        const answer = JSON.parse(line) as Answer
        answers.push(answer)
        pending -= 1
        for (const message of react(answer, answers)) send(message)
        if (pending === 0) Queue.unsafeOffer(queue, Option.none())
      })).pipe(Effect.withConfigProvider(config))
    for (const answer of answers) {
      for (const phrase of FORBIDDEN) expect(JSON.stringify(answer).toLowerCase()).not.toContain(phrase)
    }
    return answers
  })

const initialize = (id: number, clientCapabilities: unknown) => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: 1, clientCapabilities } })
const sessionNew = (id: number, mcpServers: ReadonlyArray<unknown> = []) => ({ jsonrpc: '2.0', id, method: 'session/new', params: { cwd: '/synthetic', mcpServers } })
const setOption = (id: number, sessionId: string, configId: string, value: string) => ({
  jsonrpc: '2.0',
  id,
  method: 'session/set_config_option',
  params: { sessionId, configId, value },
})
const discoveryCapabilities = { fs: { readTextFile: false, writeTextFile: false }, terminal: false }

/** The options in an answer, by id. */
const optionValues = (answer: Answer | undefined) => {
  const options = (answer?.result?.['configOptions'] ?? []) as ReadonlyArray<{ id: string; currentValue: string }>
  return Object.fromEntries(options.map((option) => [option.id, option.currentValue]))
}

const oauthRequests = (fake: FakeT3) => fake.requests.filter((request) => request.path.startsWith('/oauth/')).length

describe('ACP agent', () => {
  it.scopedLive('replays a model discovery probe: settings change, and session/close revokes before it answers', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      let liveWhileOpen = -1
      let liveWhenClosed = -1
      const answers = yield* converse(fake.config, [
        initialize(1, discoveryCapabilities),
        'Debugger listening on ws://synthetic',
        { jsonrpc: '2.0', method: 'notifications/ignored' },
        sessionNew(2),
      ], (answer) => {
        const sessionId = String(answer.result?.['sessionId'])
        if (answer.id === 2) {
          liveWhileOpen = fake.liveTokens.size
          return [
            setOption(3, sessionId, 'model', 'beta/beta-one'),
            setOption(4, sessionId, 'effort', 'high'),
            setOption(5, sessionId, 'effort', 'nonsense'),
            setOption(6, 'models-unknown', 'model', 'beta/beta-one'),
            { jsonrpc: '2.0', id: 7, method: 'session/close', params: { sessionId } },
          ]
        }
        if (answer.id === 7) liveWhenClosed = fake.liveTokens.size
        return []
      })

      expect(answers[0]?.result).toMatchObject({
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {}, resume: {} } },
      })
      expect(answers[0]?.result?.['agentCapabilities']).toHaveProperty('promptCapabilities', { image: true })
      const opened = answers[1]
      expect(opened?.result?.['sessionId']).toMatch(/^models-/)
      expect(((opened?.result?.['configOptions'] ?? []) as Array<{ id: string; category: string }>).map((option) => [option.id, option.category]))
        .toStrictEqual([['model', 'model'], ['effort', 'thought_level']])
      expect(optionValues(opened)).toStrictEqual({ model: 'alpha/alpha-large', effort: 'low' })
      // The effort already chosen carries over when the new model offers it.
      expect(optionValues(answers[2])).toStrictEqual({ model: 'beta/beta-one', effort: 'low' })
      expect(optionValues(answers[3])).toStrictEqual({ model: 'beta/beta-one', effort: 'high' })
      expect(answers[4]?.error?.code).toBe(-32602)
      expect(answers[5]?.error).toStrictEqual({ code: -32602, message: 'This process has no open session with the id models-unknown.' })
      expect(answers[6]?.result).toStrictEqual({})
      expect(liveWhileOpen).toBe(1)
      expect(liveWhenClosed).toBe(0)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('revokes an open discovery session when standard input ends', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const answers = yield* converse(fake.config, [initialize(1, discoveryCapabilities), sessionNew(2)])
      expect(answers[1]?.result?.['sessionId']).toMatch(/^models-/)
      expect(fake.issuedTokens).toHaveLength(1)
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('replays the sign-in probe: answers from the runtime file without signing in', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const answers = yield* converse(fake.config, [initialize(1, {}), sessionNew(2)], (answer) => {
        if (answer.id !== 2) return []
        const sessionId = String(answer.result?.['sessionId'])
        return [
          setOption(3, sessionId, 'model', 'x'),
          { jsonrpc: '2.0', id: 4, method: 'session/close', params: { sessionId } },
          { jsonrpc: '2.0', id: 5, method: 'session/close' },
        ]
      })
      expect(answers[1]?.result?.['sessionId']).toMatch(/^probe-/)
      expect(answers[1]?.result).not.toHaveProperty('configOptions')
      expect(answers[2]?.error).toStrictEqual({ code: -32602, message: 'That session has no settings to change.' })
      expect(answers[3]?.result).toStrictEqual({})
      expect(answers[4]?.result).toStrictEqual({})
      expect(oauthRequests(fake)).toBe(0)
      expect(fake.requests).toHaveLength(0)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('answers -32000 with one sentence when T3 Code is not running', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const answers = yield* converse(homes.config, [initialize(1, {}), sessionNew(2), initialize(3, discoveryCapabilities), sessionNew(4)])
      for (const answer of [answers[1], answers[3]]) {
        expect(answer?.error?.code).toBe(-32000)
        expect(answer?.error?.message).toMatch(/^T3 Code is not running: [^\n]*\.$/)
      }
    }).pipe(Effect.provide(platform)))

  it.scopedLive('answers -32000 when T3 Code refuses the sign-in and -32603 when the model list cannot be read', () =>
    Effect.gen(function* () {
      const refusing = yield* makeFakeT3({ refuse: { step: 'token', status: 400 } })
      const refused = yield* converse(refusing.config, [initialize(1, discoveryCapabilities), sessionNew(2)])
      expect(refused[1]?.error).toMatchObject({ code: -32000 })

      const odd = yield* makeFakeT3({ capabilities: { providers: 3 } })
      const unreadable = yield* converse(odd.config, [initialize(1, discoveryCapabilities), sessionNew(2)])
      expect(unreadable[1]?.error).toMatchObject({ code: -32603 })
      expect(odd.issuedTokens).toHaveLength(1)
      expect(odd.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('refuses requests it cannot serve with one sentence each, and revokes a session that could not open', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const missing = join(fake.home, 'no-such-folder')
      const answers = yield* converse(fake.config, [
        initialize(1, discoveryCapabilities),
        { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: missing, mcpServers: [{ type: 'http', name: 'linear_workbench', url: 'http://127.0.0.1:1/mcp', headers: [] }] } },
        { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 'x', prompt: [] } },
        { jsonrpc: '2.0', id: 4, method: 'session/resume', params: { sessionId: 'x' } },
        { jsonrpc: '2.0', id: 5, method: 'authenticate', params: {} },
        { jsonrpc: '2.0', id: 6, method: 'session/set_config_option', params: { sessionId: 'x' } },
        { jsonrpc: '2.0', id: 7, method: 'session/load', params: { sessionId: 'x' } },
        { jsonrpc: '2.0', id: 8, method: 'session/prompt', params: { sessionId: 'x' } },
        { jsonrpc: '2.0', id: 9, method: 'session/resume', params: {} },
        { jsonrpc: '2.0', id: 10, method: 'session/new', params: { mcpServers: [{ type: 'http', name: 'linear_workbench', url: 'http://127.0.0.1:1/mcp', headers: [] }] } },
      ])
      expect(answers[1]?.error).toStrictEqual({ code: -32603, message: 'The folder ' + missing + ' could not be found.' })
      expect(answers[2]?.error).toStrictEqual({ code: -32602, message: 'This process has no open session with the id x.' })
      expect(answers[3]?.error).toStrictEqual({ code: -32603, message: 'This agent cannot read the session id x.' })
      expect(answers[4]?.error).toStrictEqual({ code: -32601, message: 'The method authenticate is not supported by this agent.' })
      expect(answers[5]?.error?.code).toBe(-32602)
      expect(answers[6]?.error).toStrictEqual({ code: -32601, message: 'The method session/load is not supported by this agent.' })
      expect(answers[7]?.error).toStrictEqual({ code: -32602, message: 'The session/prompt parameters are not valid.' })
      expect(answers[8]?.error).toStrictEqual({ code: -32602, message: 'The session/resume parameters are not valid.' })
      expect(answers[9]?.error).toStrictEqual({ code: -32602, message: 'The session/new parameters are not valid.' })
      expect(fake.issuedTokens).toHaveLength(1)
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('reports when T3 Code offers no models', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ capabilities: { providers: [] } })
      const answers = yield* converse(fake.config, [initialize(1, discoveryCapabilities), sessionNew(2)], (answer) =>
        answer.id === 2 ? [setOption(3, String(answer.result?.['sessionId']), 'model', 'x')] : [])
      expect(answers[1]?.result?.['configOptions']).toStrictEqual([])
      expect(answers[2]?.error).toStrictEqual({ code: -32602, message: 'T3 Code offers no models to choose from.' })
    }).pipe(Effect.provide(platform)))

  it.scopedLive('stops a discovery and revokes its token at once when standard input ends mid-way', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ mcpDelayMs: 3000 })
      const queue = yield* Queue.unbounded<Option.Option<string>>()
      const answers: Array<Answer> = []
      for (const message of [initialize(1, discoveryCapabilities), sessionNew(2)]) Queue.unsafeOffer(queue, Option.some(JSON.stringify(message) + '\n'))
      const input = Stream.fromQueue(queue).pipe(Stream.takeWhile(Option.isSome), Stream.map((line) => line.value))
      const agent = yield* Effect.fork(runAgent(input, (line) => Effect.sync(() => void answers.push(JSON.parse(line) as Answer))).pipe(Effect.withConfigProvider(fake.config)))
      // Mid-way means signed in and waiting for T3's model list: the first MCP
      // request has arrived, so the agent holds the token. (Stopping during the
      // token step itself is covered in sign-in.spec.ts.)
      // Stops waiting if the discovery has already answered, so an early
      // failure shows the agent's answer instead of a test timeout.
      yield* Effect.promise(async () => {
        while (!fake.requests.some((request) => request.path === '/mcp') && answers.length < 2) await new Promise((resolve) => setTimeout(resolve, 10))
      })
      expect(answers).toHaveLength(1)
      expect(fake.issuedTokens).toHaveLength(1)
      const ended = Date.now()
      Queue.unsafeOffer(queue, Option.none())
      yield* Fiber.join(agent)
      const finished = Date.now()

      const revoke = fake.requests.find((request) => request.path === '/oauth/mcp/revoke')
      expect(revoke).toBeDefined()
      expect((revoke?.at ?? Number.POSITIVE_INFINITY) - ended).toBeLessThan(1000)
      expect(finished - ended).toBeLessThan(1000)
      expect(fake.liveTokens.size).toBe(0)
      expect(answers[1]?.error).toStrictEqual({ code: -32603, message: 'Linear\'s worker stopped the agent before T3 Code listed its models.' })
    }).pipe(Effect.provide(platform)))

  it.scopedLive('revokes the token of a discovery stopped while T3 answers the token step, before answering', () =>
    Effect.gen(function* () {
      // T3 has issued the token but holds its answer when standard input ends:
      // the agent must wait for the answer and revoke the token, not drop it.
      const gate = makeGate()
      const fake = yield* makeFakeT3({ tokenGate: gate.promise })
      const queue = yield* Queue.unbounded<Option.Option<string>>()
      const answers: Array<Answer> = []
      let answeredAt = Number.POSITIVE_INFINITY
      for (const message of [initialize(1, discoveryCapabilities), sessionNew(2)]) Queue.unsafeOffer(queue, Option.some(JSON.stringify(message) + '\n'))
      const input = Stream.fromQueue(queue).pipe(Stream.takeWhile(Option.isSome), Stream.map((line) => line.value))
      const write = (line: string) => Effect.sync(() => {
        const answer = JSON.parse(line) as Answer
        if (answer.id === 2) answeredAt = Date.now()
        answers.push(answer)
      })
      const agent = yield* Effect.fork(runAgent(input, write).pipe(Effect.withConfigProvider(fake.config)))
      yield* Effect.promise(async () => {
        while (fake.issuedTokens.length === 0 && answers.length < 2) await new Promise((resolve) => setTimeout(resolve, 10))
      })
      expect(answers).toHaveLength(1)
      const ended = Date.now()
      Queue.unsafeOffer(queue, Option.none())
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 100)))
      expect(answers).toHaveLength(1)
      gate.open()
      yield* Fiber.join(agent)
      const finished = Date.now()

      const revoke = fake.requests.find((request) => request.path === '/oauth/mcp/revoke')
      expect(revoke).toBeDefined()
      expect(revoke?.at ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(answeredAt)
      expect(finished - ended).toBeLessThan(1000 + Duration.toMillis(GRANT_LIMIT))
      expect(fake.liveTokens.size).toBe(0)
      expect(answers[1]?.error).toStrictEqual({ code: -32603, message: 'Linear\'s worker stopped the agent before T3 Code listed its models.' })
    }).pipe(Effect.provide(platform)))

  it.scopedLive('answers session/close within the revoke limit when T3 never answers the revocation', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ hang: ['revoke'] })
      let opened = 0
      let closedAfter = Number.POSITIVE_INFINITY
      const answers = yield* converse(fake.config, [initialize(1, discoveryCapabilities), sessionNew(2)], (answer) => {
        if (answer.id === 2) {
          opened = Date.now()
          return [{ jsonrpc: '2.0', id: 3, method: 'session/close', params: { sessionId: String(answer.result?.['sessionId']) } }]
        }
        if (answer.id === 3) closedAfter = Date.now() - opened
        return []
      })
      expect(answers[2]?.result).toStrictEqual({})
      expect(fake.requests.filter((request) => request.path === '/oauth/mcp/revoke')).toHaveLength(1)
      expect(closedAfter).toBeLessThan(Duration.toMillis(REVOKE_LIMIT) + 1500)
    }).pipe(Effect.provide(platform)), 15_000)

  it.scopedLive('offers every effort any model has in the discovery answer, and the model\'s own efforts after a change', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({
        capabilities: {
          providers: [
            { providerInstanceId: 'plain', displayName: null, models: [{ id: 'plain-one', favorite: true }] },
            { providerInstanceId: 'deep', displayName: 'Deep', models: [{ id: 'deep-one', favorite: true, options: [{ id: 'effort', values: ['low', 'High'], default: 'High' }] }] },
            { providerInstanceId: 'wide', displayName: 'Wide', models: [{ id: 'wide-one', favorite: true, options: [{ id: 'reasoningEffort', values: ['minimal', 'max'] }] }] },
          ],
        },
      })
      const answers = yield* converse(fake.config, [initialize(1, discoveryCapabilities), sessionNew(2)], (answer) =>
        answer.id === 2 ? [setOption(3, String(answer.result?.['sessionId']), 'model', 'deep/deep-one')] : [])
      const discovered = (answers[1]?.result?.['configOptions'] ?? []) as ReadonlyArray<{ id: string; currentValue: string; options: ReadonlyArray<{ value: string; name: string }> }>
      expect(discovered[0]?.options[0]).toStrictEqual({ value: 'plain/plain-one', name: 'plain - plain-one' })
      expect(discovered[1]?.options.map((option) => option.value)).toStrictEqual(['minimal', 'low', 'high', 'max'])
      expect(discovered[1]?.currentValue).toBe('low')
      const changed = (answers[2]?.result?.['configOptions'] ?? []) as ReadonlyArray<{ id: string; currentValue: string; options: ReadonlyArray<{ value: string }> }>
      expect(changed[1]?.options.map((option) => option.value)).toStrictEqual(['low', 'High'])
      expect(changed[1]?.currentValue).toBe('High')
    }).pipe(Effect.provide(platform)))

  it.scoped('runs against a T3 client layer of its own, without HTTP', () =>
    Effect.gen(function* () {
      // The first look finds T3 stopped; later ones never finish, so the
      // discovery after the end of input can only end by being stopped.
      let looks = 0
      const locate = Effect.suspend(() => {
        looks += 1
        return looks === 1 ? Effect.fail(new T3NotRunning({ message: 'T3 Code is not running: synthetic.' })) : Effect.never
      })
      const client = Layer.succeed(T3Client, {
        locate,
        findBinary: Effect.die('unused'),
        signIn: () => Effect.die('unused'),
        connect: () => Effect.die('unused'),
        capabilities: () => Effect.die('unused'),
        projects: () => Effect.die('unused'),
        call: () => Effect.die('unused'),
        upload: () => Effect.die('unused'),
        revoke: () => Effect.die('unused'),
      })
      const answers: Array<Answer> = []
      yield* runAgent(Stream.make([initialize(1, {}), sessionNew(2), initialize(3, discoveryCapabilities), sessionNew(4)].map((message) => JSON.stringify(message)).join('\n') + '\n'), (line) =>
        Effect.sync(() => void answers.push(JSON.parse(line) as Answer))).pipe(Effect.provide(Layer.merge(client, NodeContext.layer)))
      expect(answers[1]?.error).toStrictEqual({ code: -32000, message: 'T3 Code is not running: synthetic.' })
      expect(answers[3]?.error).toStrictEqual({ code: -32603, message: 'Linear\'s worker stopped the agent before T3 Code listed its models.' })
    }))
})
