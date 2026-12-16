/**
 * @file tests/src/acp/questions-flow.spec.ts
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
import { Effect } from 'effect'
import { sessionIdFor } from '../../../src/acp/prompt.js'
import { answer, callsTo, cancel, converse, fakeWithProject, initialize, type Line, opened, prompt, sessionNew, updates, withVariables } from '../../support/conversation.js'
import type { FakeQuestionRequest, RunScript } from '../../support/fake-threads.js'
import { makeRepository } from '../../support/git.js'
import { platform } from '../../support/platform.js'

// T3's questions reaching Linear: the worker is asked with
// `elicitation/create` while the prompt runs, and its answer goes back to T3
// through `t3_pending_request`. Every value is synthetic.

const THREAD = 'thr-synthetic-1'
const LINK = 'https://app.t3.codes/threads/local/' + THREAD
const linkFor = (threadId: string) => 'https://app.t3.codes/threads/local/' + threadId

const DATABASE: FakeQuestionRequest = {
  requestId: 'req-1',
  questions: [{ id: 'q1', header: 'Database', question: 'Which database?', options: [{ label: 'Postgres', description: 'The usual one', value: 'postgres' }, { label: 'SQLite' }] }],
}

/** A run that asks the question, then finishes once it is answered. */
const askingRun = (request: FakeQuestionRequest): RunScript => ({
  steps: [
    { status: 'waiting', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'One question first.' }], questions: [request] },
    { status: 'completed', items: [{ itemId: 'a2', type: 'assistant_message', status: 'completed', text: 'Using it.' }] },
  ],
})

const reply = (line: Line, result: unknown) => ({ jsonrpc: '2.0', id: line.id, result })
const texts = (lines: ReadonlyArray<Line>) =>
  updates(lines).filter((update) => update?.['sessionUpdate'] === 'agent_message_chunk').map((update) => (update?.['content'] as { text: string }).text)
const responds = (fake: Parameters<typeof callsTo>[0]) => callsTo(fake, 't3_pending_request').filter((call) => call['action'] === 'respond')

describe('T3 questions in Linear', () => {
  it.scopedLive('asks the worker with a form and answers T3 with the chosen value', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [askingRun(DATABASE)], linkFor })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Set up storage.'])]
        if (line.method === 'elicitation/create') return [reply(line, { action: 'accept', content: { q1: 'Postgres' } })]
        return []
      })
      const asked = lines.filter((line) => line.method === 'elicitation/create')
      expect(asked).toHaveLength(1)
      expect(asked[0]?.params).toStrictEqual({
        sessionId: sessionIdFor(THREAD),
        mode: 'form',
        message: 'T3 Code has a question for this session.',
        requestedSchema: {
          type: 'object',
          properties: {
            q1: {
              type: 'string',
              title: 'Database',
              description: 'Which database?\n\n- Postgres: The usual one\n- SQLite',
              oneOf: [{ const: 'postgres', title: 'Postgres' }, { const: 'SQLite', title: 'SQLite' }],
            },
          },
          required: ['q1'],
        },
      })
      expect(responds(fake)).toStrictEqual([{ action: 'respond', threadId: THREAD, requestId: 'req-1', answers: { q1: 'postgres' } }])
      expect(texts(lines)).toStrictEqual(['One question first.', 'Using it.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(lines.findIndex((line) => line.method === 'elicitation/create')).toBeLessThan(lines.findIndex((line) => line.id === 3))
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('leaves a cancelled question in T3 and says to answer it there, with the thread link', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [askingRun(DATABASE)], linkFor })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Set up storage.'])]
        if (line.method === 'elicitation/create') return [reply(line, { action: 'cancel' })]
        return []
      })
      expect(responds(fake)).toStrictEqual([])
      expect(fake.t3.pending.get(THREAD)?.[0]?.status).toBe('pending')
      expect(texts(lines).at(-1)).toBe('\n\nT3 Code is still waiting for an answer to its question; answer it in T3 Code, then send another message here. The thread is at ' + LINK + ' .')
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('stops waiting for the worker when the question is answered in T3 first, and ignores the late answer', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [askingRun(DATABASE)] })
      let form: Line | undefined
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Set up storage.'])]
        if (line.method === 'elicitation/create') {
          form = line
          fake.t3.answerInT3(THREAD, 'req-1')
        }
        // The worker's answer comes only after the turn ended, then the next prompt.
        if (line.id === 3 && form !== undefined) return [reply(form, { action: 'accept', content: { q1: 'SQLite' } }), prompt(4, sessionIdFor(THREAD), ['Carry on.'])]
        return []
      })
      expect(form).toBeDefined()
      expect(responds(fake)).toStrictEqual([])
      expect(fake.t3.pending.get(THREAD)?.[0]?.answers).toStrictEqual({ answeredIn: 't3' })
      expect(texts(lines)).toStrictEqual(['One question first.', 'Using it.', 'Done.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(answer(lines, 4)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('follows the new run an answer to a waiting question starts', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const later: RunScript = { steps: [{ status: 'completed', items: [{ itemId: 'b1', type: 'assistant_message', status: 'completed', text: 'Set up SQLite.' }] }] }
      const asking: RunScript = {
        steps: [{
          status: 'completed',
          items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Which one should I use?' }],
          questions: [{ ...DATABASE, capability: 'message' }],
        }],
      }
      const fake = yield* fakeWithProject(repository, { runs: [asking, later] })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Set up storage.'])]
        if (line.method === 'elicitation/create') return [reply(line, { action: 'accept', content: { q1: 'sqlite' } })]
        return []
      })
      expect(responds(fake)).toStrictEqual([{ action: 'respond', threadId: THREAD, requestId: 'req-1', answers: { q1: 'SQLite' } }])
      expect(texts(lines)).toStrictEqual(['Which one should I use?', 'Set up SQLite.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('never asks a worker without forms, and sends the user to T3 with the link', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [askingRun(DATABASE)], linkFor })
      const plain = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { subagents: {} } } }
      const lines = yield* converse(fake.config, [plain, sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [prompt(3, sessionId, ['Set up storage.'])]
      })
      expect(lines.filter((line) => line.method === 'elicitation/create')).toStrictEqual([])
      expect(callsTo(fake, 't3_pending_request')).toStrictEqual([])
      expect(texts(lines).at(-1)).toBe(
        '\n\nT3 Code is waiting for an approval or an answer in the T3 thread; answer it in T3 Code, then send another message here. The thread is at ' + LINK + ' .',
      )
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('keeps an approval in T3 and links the thread, without asking the worker', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const approval: RunScript = { steps: [{ status: 'waiting', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'May I run the migration?' }], approval: true }] }
      const fake = yield* fakeWithProject(repository, { runs: [approval], linkFor })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [prompt(3, sessionId, ['Migrate.'])]
      })
      expect(lines.filter((line) => line.method === 'elicitation/create')).toStrictEqual([])
      expect(texts(lines)).toStrictEqual([
        'May I run the migration?',
        '\n\nT3 Code is waiting for an approval or an answer in the T3 thread; answer it in T3 Code, then send another message here. The thread is at ' + LINK + ' .',
      ])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('answers that do not reach T3 at once', () => {
  /** A run that asks a question it does not wait on, then ends with the next message. */
  const later: RunScript = { steps: [{ status: 'completed', items: [{ itemId: 'b1', type: 'assistant_message', status: 'completed', text: 'Set up SQLite.' }] }] }

  it.scopedLive('takes T3 saying a question was already answered, after a broken connection, as the answer having arrived', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const asking: RunScript = { steps: [{ status: 'completed', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Which one should I use?' }], questions: [{ ...DATABASE, capability: 'message' }] }] }
      let dropped = false
      const fake = yield* fakeWithProject(repository, { runs: [asking, later] }, {
        dropAnswer: (name, args) => {
          if (dropped || name !== 't3_pending_request' || args['action'] !== 'respond') return false
          dropped = true
          return true
        },
      })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Set up storage.'])]
        if (line.method === 'elicitation/create') return [reply(line, { action: 'accept', content: { q1: 'sqlite' } })]
        return []
      })
      expect(dropped).toBe(true)
      expect(responds(fake)).toHaveLength(2)
      expect(texts(lines)).toStrictEqual(['Which one should I use?', 'Set up SQLite.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('follows the run an answer starts once the running run that asked has ended', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const asking: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Which one should I use?' }], questions: [{ ...DATABASE, capability: 'message' }] },
          { status: 'completed', items: [{ itemId: 'a2', type: 'assistant_message', status: 'completed', text: 'Finishing up.' }], awaitAnswers: true },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [asking, later] })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Set up storage.'])]
        if (line.method === 'elicitation/create') return [reply(line, { action: 'accept', content: { q1: 'sqlite' } })]
        return []
      })
      expect(responds(fake)).toStrictEqual([{ action: 'respond', threadId: THREAD, requestId: 'req-1', answers: { q1: 'SQLite' } }])
      expect(texts(lines)).toStrictEqual(['Which one should I use?', 'Finishing up.', 'Set up SQLite.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('says to answer in T3 when the worker cancels a question the ended run asked', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const asking: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Thinking.' }] },
          { status: 'completed', items: [{ itemId: 'a2', type: 'assistant_message', status: 'completed', text: 'Which one should I use?' }], questions: [{ ...DATABASE, capability: 'message' }] },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [asking], linkFor })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Set up storage.'])]
        if (line.method === 'elicitation/create') return [reply(line, { action: 'cancel' })]
        return []
      })
      expect(responds(fake)).toStrictEqual([])
      expect(texts(lines)).toStrictEqual([
        'Thinking.',
        'Which one should I use?',
        '\n\nT3 Code is still waiting for an answer to its question; answer it in T3 Code, then send another message here. The thread is at ' + LINK + ' .',
      ])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('answers a cancel at once while an answer waits for T3 to come back', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [askingRun(DATABASE)] })
      let cancelledAt = 0
      let answeredAt = 0
      const lines = yield* converse(withVariables(fake, { T3_LINEAR_RECONNECT_SECONDS: '20' }), [initialize(1), sessionNew(2, repository.main)], (line, _lines, after) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Set up storage.'])]
        if (line.method === 'elicitation/create') {
          void fake.stop().then(() => {
            cancelledAt = Date.now() + 300
            after(cancel(sessionIdFor(THREAD)), 300)
          })
          // Answered once T3 is gone, so the answer waits for it to come back.
          after(reply(line, { action: 'accept', content: { q1: 'Postgres' } }), 100)
        }
        if (line.id === 3) answeredAt = Date.now()
        return []
      })
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(answeredAt - cancelledAt).toBeLessThan(5_000)
    }).pipe(Effect.provide(platform)), 60_000)
})
