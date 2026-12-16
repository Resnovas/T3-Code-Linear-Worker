/**
 * @file tests/src/acp/resilience.spec.ts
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
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sessionIdFor } from '../../../src/acp/prompt.js'
import { answer, callsTo, close, converse, fakeWithProject, initialize, type Line, opened, prompt, resume, sessionNew, updates, withVariables } from '../../support/conversation.js'
import type { RunScript } from '../../support/fake-threads.js'
import { makeRepository } from '../../support/git.js'
import { platform } from '../../support/platform.js'

// Images sent to T3, T3 restarting or going away mid-prompt, resuming a
// thread that changed in T3, and long items read by offset or by id. Every
// value is synthetic.

const THREAD = 'thr-synthetic-1'
const WORKBENCH = [{ type: 'http', name: 'linear_workbench', url: 'http://127.0.0.1:9/mcp', headers: [] }]

/** A small synthetic PNG: the signature and a few bytes. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x01, 0x02, 0x03])

const withBlocks = (id: number, sessionId: string, blocks: ReadonlyArray<unknown>) => ({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: blocks } })
const texts = (lines: ReadonlyArray<Line>) =>
  updates(lines).filter((update) => update?.['sessionUpdate'] === 'agent_message_chunk').map((update) => (update?.['content'] as { text: string }).text)

/** A run whose reply grows over three steps. */
const growingRun: RunScript = {
  steps: [
    { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Part one' }] },
    { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Part one, part two' }] },
    { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Part one, part two, part three' }] },
    { status: 'completed', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Part one, part two, part three.' }] },
  ],
}

describe('images', () => {
  it.scopedLive('uploads an image to T3 without the token, asks again for an expired address, and sends it with the message', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { expireUploads: 1 })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [withBlocks(3, sessionId, [{ type: 'text', text: 'See the screenshot.' }, { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }])]
      })
      const upload = { upload: { type: 'image', name: 'image-1.png', mimeType: 'image/png', sizeBytes: PNG.length } }
      expect(callsTo(fake, 't3_attachment_prepare_upload')).toStrictEqual([upload, upload])
      expect(fake.t3.attachments.get('att-synthetic-1')?.bytes).toBeUndefined()
      expect(fake.t3.attachments.get('att-synthetic-2')?.bytes).toStrictEqual(PNG)
      const posts = fake.requests.filter((request) => request.path.startsWith('/api/attachments/upload/'))
      expect(posts.map((request) => request.path)).toStrictEqual(['/api/attachments/upload/upload-1.sig', '/api/attachments/upload/upload-2.sig'])
      for (const post of posts) expect(post.headers.authorization).toBeUndefined()
      expect(callsTo(fake, 't3_thread_send_attachments')).toStrictEqual([{ threadId: THREAD, message: 'See the screenshot.', attachments: [{ type: 'image', id: 'att-synthetic-2', name: 'image-1.png', mimeType: 'image/png', sizeBytes: PNG.length }] }])
      expect(callsTo(fake, 't3_thread_send')).toStrictEqual([])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('leaves out an image over T3\'s limit and one of a type T3 does not take, and says so in the message', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const large = Buffer.alloc(10 * 1024 * 1024 + 1, 7).toString('base64')
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [withBlocks(3, sessionId, [
          { type: 'text', text: 'Two pictures.' },
          { type: 'image', data: large, mimeType: 'image/png' },
          { type: 'image', data: PNG.toString('base64'), mimeType: 'image/bmp' },
        ])]
      })
      expect(callsTo(fake, 't3_attachment_prepare_upload')).toStrictEqual([])
      expect(callsTo(fake, 't3_thread_send').map((call) => call['message'])).toStrictEqual([
        'Two pictures.\n\n[An attachment was left out: the image is larger than T3 Code\'s limit of 10 MB.]\n\n'
        + '[An attachment was left out: T3 Code takes only GIF, JPEG, PNG and WebP images, and this one is image/bmp.]',
      ])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)
  it.scopedLive('sends nothing when the only attachment is over T3\'s limit, and says why', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const large = Buffer.alloc(10 * 1024 * 1024 + 1, 7).toString('base64')
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [withBlocks(3, sessionId, [{ type: 'image', data: large, mimeType: 'image/png' }])]
      })
      expect(callsTo(fake, 't3_attachment_prepare_upload')).toStrictEqual([])
      expect(callsTo(fake, 't3_thread_send')).toStrictEqual([])
      expect(texts(lines)).toStrictEqual(['Nothing was sent to T3 Code. [An attachment was left out: the image is larger than T3 Code\'s limit of 10 MB.]'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('T3 restarting', () => {
  it.scopedLive('signs in again after a restart mid-prompt, revokes the old token and relays the rest without repeating', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [growingRun] })
      const firstOrigin = fake.origin
      let restarted = false
      let revokedBeforeAnswer = false
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Write it.'])]
        if (!restarted && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          restarted = true
          void fake.restart()
        }
        if (line.id === 3) revokedBeforeAnswer = fake.requests.some((request) => request.path === '/oauth/mcp/revoke' && request.body.includes('synthetic-token-1'))
        return []
      })
      expect(restarted).toBe(true)
      expect(fake.origin).not.toBe(firstOrigin)
      expect(texts(lines).join('')).toBe('Part one, part two, part three.')
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(revokedBeforeAnswer).toBe(true)
      expect(fake.issuedTokens.length).toBeGreaterThanOrEqual(2)
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('signs in again when T3 no longer accepts the token', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [growingRun] })
      let dropped = false
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Write it.'])]
        if (!dropped && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          dropped = true
          fake.liveTokens.clear()
        }
        return []
      })
      expect(texts(lines).join('')).toBe('Part one, part two, part three.')
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(fake.issuedTokens).toHaveLength(2)
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('ends the turn with one sentence when T3 does not come back in time', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [growingRun] })
      let stopped = false
      const started = Date.now()
      const lines = yield* converse(withVariables(fake, { T3_LINEAR_RECONNECT_SECONDS: '1' }), [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Write it.'])]
        if (!stopped && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          stopped = true
          void fake.stop()
        }
        return []
      })
      expect(texts(lines)).toStrictEqual(['Part one', 'T3 Code stopped answering; the run may still be going in T3.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(Date.now() - started).toBeLessThan(15_000)
    }).pipe(Effect.provide(platform)), 30_000)
})

describe('resuming a thread that changed in T3', () => {
  it.scopedLive('opens a replacement for an archived or moved thread under the old id, says why, and finds it again on the next resume', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const base = { projectId: 'project-demo', runtimeMode: 'full-access', modelSelection: { instanceId: 'alpha', model: 'alpha-large' } }
      const fake = yield* fakeWithProject(repository, {
        threads: [
          { ...base, threadId: 'thr-archived', title: 'Old work', worktreePath: null, archived: true, itemCount: 2 },
          { ...base, threadId: 'thr-shelved', title: 'Other work', worktreePath: null, archived: true },
          { ...base, threadId: 'thr-moved', title: 'Branch work', worktreePath: repository.worktree },
        ],
      })
      const archived = sessionIdFor('thr-archived')
      const moved = sessionIdFor('thr-moved')
      const withoutFolder = { jsonrpc: '2.0', id: 5, method: 'session/resume', params: { sessionId: sessionIdFor('thr-shelved'), mcpServers: WORKBENCH } }
      const lines = yield* converse(fake.config, [
        initialize(1),
        resume(2, archived, repository.main),
        resume(3, sessionIdFor('thr-deleted'), repository.main),
        resume(4, moved, repository.main),
        withoutFolder,
      ], (line) => {
        if (line.id === 5) return [prompt(6, archived, ['Carry on.'])]
        if (line.id === 6) return [close(7, archived)]
        if (line.id === 7) return [resume(8, archived, repository.main)]
        return []
      })
      expect(answer(lines, 2)?.result?.['sessionId']).toBe(archived)
      expect(answer(lines, 3)?.error).toStrictEqual({ code: -32002, message: 'The T3 thread for this session was not found.' })
      expect(answer(lines, 4)?.result?.['sessionId']).toBe(moved)
      expect(answer(lines, 5)?.error).toStrictEqual({ code: -32002, message: 'The T3 thread for this session was archived in T3 Code, and no folder was given to open a new one in.' })
      expect(answer(lines, 8)?.result?.['sessionId']).toBe(archived)
      expect(callsTo(fake, 't3_thread_launch').map((call) => call['workspaceStrategy'])).toStrictEqual([{ type: 'root' }, { type: 'root' }])
      expect(callsTo(fake, 't3_thread_send').map((call) => [call['threadId'], call['message']])).toStrictEqual([['thr-synthetic-1', 'Carry on.']])
      expect(texts(lines)).toStrictEqual(['This session moved to a new T3 thread, because its old thread was archived in T3 Code.', 'Done.'])
      expect(fake.t3.threads.get('thr-archived')?.archived).toBe(true)
      const aliases = JSON.parse(readFileSync(join(fake.home, '.t3-linear-worker', 'session-aliases.json'), 'utf8'))
      expect(aliases).toStrictEqual({ aliases: { [archived]: 'thr-synthetic-1', [moved]: 'thr-synthetic-2' } })
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 30_000)
})

describe('long items', () => {
  it.scopedLive('reads a growing message on from where the last read ended', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const first = 'A'.repeat(50)
      const second = first + 'B'.repeat(30)
      const run: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: first }] },
          { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: second }] },
          { status: 'completed', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: second }] },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [run], textCap: 20 })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [prompt(3, sessionId, ['Write a lot.'])]
      })
      const offsets = callsTo(fake, 't3_thread_read').filter((read) => read['itemId'] === 'a1').map((read) => Number(read['textOffset']))
      expect(offsets.length).toBeGreaterThan(0)
      for (let index = 1; index < offsets.length; index += 1) expect(offsets[index]).toBeGreaterThan(offsets[index - 1] as number)
      expect(texts(lines).join('')).toBe(second)
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('keeps a status marker cut by a partial read out of the relayed text', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const full = 'Waiting on you. <!-- linear:status:waiting --> Back soon.'
      const run: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: full.slice(0, 26) }] },
          { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: full.slice(0, 40) }] },
          { status: 'completed', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: full }] },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [run], textCap: 12 })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [prompt(3, sessionId, ['Write it.'])]
      })
      expect(texts(lines).join('')).toBe('Waiting on you.  Back soon.')
      for (const text of texts(lines)) expect(text).not.toContain('<')
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('moves the cursor past a long command and reads the command again by its id', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const run: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'c1', type: 'command_execution', status: 'running', text: '$ make\n' }, { itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Building.' }] },
          { status: 'running', items: [{ itemId: 'a2', type: 'assistant_message', status: 'completed', text: 'Still building.' }] },
          { status: 'completed', items: [{ itemId: 'c1', type: 'command_execution', status: 'completed', text: '$ make\nok' }, { itemId: 'a3', type: 'assistant_message', status: 'completed', text: 'Built.' }] },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [run] })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [prompt(3, sessionId, ['Build it.'])]
      })
      const reads = callsTo(fake, 't3_thread_read')
      const commandPosition = fake.t3.threads.get(THREAD)?.items.find((item) => item.itemId === 'c1')?.position ?? -1
      expect(Math.max(...reads.map((read) => typeof read['afterPosition'] === 'number' ? read['afterPosition'] : -1))).toBeGreaterThan(commandPosition)
      expect(reads.filter((read) => read['itemId'] === 'c1').length).toBeGreaterThan(0)
      expect(updates(lines).filter((update) => update?.['toolCallId'] === 'c1').map((update) => update?.['status'])).toStrictEqual(['in_progress', 'completed'])
      expect(texts(lines)).toStrictEqual(['Building.', 'Still building.', 'Built.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('connections that break', () => {
  it.scopedLive('opens the conversation again with the same token when T3 forgets it, as after a restart on the same port', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [growingRun] })
      let forgot = false
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Write it.'])]
        if (!forgot && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          forgot = true
          fake.forgetConversations()
        }
        return []
      })
      expect(forgot).toBe(true)
      expect(texts(lines).join('')).toBe('Part one, part two, part three.')
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(fake.issuedTokens).toHaveLength(1)
      expect(fake.requests.filter((request) => request.path === '/mcp' && request.body.includes('"initialize"'))).toHaveLength(2)
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('revokes the old token where T3 now runs, not at the old port another program took', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [growingRun] })
      let restarted = false
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Write it.'])]
        if (!restarted && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          restarted = true
          void fake.restart({ squatOldPort: true })
        }
        return []
      })
      expect(restarted).toBe(true)
      expect(texts(lines).join('')).toBe('Part one, part two, part three.')
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(fake.squatted.filter((request) => request.path === '/oauth/mcp/revoke')).toStrictEqual([])
      expect(fake.requests.some((request) => request.path === '/oauth/mcp/revoke' && request.body.includes('synthetic-token-1'))).toBe(true)
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('does not send a message with attachments twice when the connection breaks after T3 took it', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      let dropped = false
      const fake = yield* fakeWithProject(repository, {}, {
        dropAnswer: (name) => {
          if (dropped || name !== 't3_thread_send_attachments') return false
          dropped = true
          return true
        },
      })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [withBlocks(3, sessionId, [{ type: 'text', text: 'See the screenshot.' }, { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }])]
      })
      expect(dropped).toBe(true)
      expect(callsTo(fake, 't3_thread_send_attachments')).toHaveLength(1)
      expect(texts(lines)).toStrictEqual(['Done.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('uploads an image again where T3 now runs when the upload connection breaks as T3 restarts', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, {}, { restartOnUpload: 1 })
      const firstOrigin = fake.origin
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = opened(line)
        return sessionId === undefined ? [] : [withBlocks(3, sessionId, [{ type: 'text', text: 'See the screenshot.' }, { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }])]
      })
      expect(fake.origin).not.toBe(firstOrigin)
      const sent = callsTo(fake, 't3_thread_send_attachments')
      expect(sent).toHaveLength(1)
      expect(sent[0]?.['message']).toBe('See the screenshot.')
      const attachments = sent[0]?.['attachments'] as ReadonlyArray<{ readonly id: string }>
      expect(attachments).toHaveLength(1)
      expect(fake.t3.attachments.get(attachments[0]?.id ?? '')?.bytes).toStrictEqual(PNG)
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 30_000)
})

describe('T3 stopping for good', () => {
  const STOPPED = 'T3 Code stopped answering; the run may still be going in T3.'

  it.scopedLive('ends the turn within one reconnect limit when T3 is gone before the first message, without leaving anything out', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      let promptedAt = 0
      let answeredAt = 0
      const image = { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }
      const lines = yield* converse(withVariables(fake, { T3_LINEAR_RECONNECT_SECONDS: '2' }), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) {
          void fake.stop().then(() => {
            promptedAt = Date.now()
          })
          later(withBlocks(3, sessionId, [{ type: 'text', text: 'Fix the login bug' }, image, image]), 300)
        }
        if (line.id === 3) answeredAt = Date.now()
        return []
      })
      expect(texts(lines)).toStrictEqual([STOPPED])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(answeredAt - promptedAt).toBeLessThan(5_000)
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('ends the turns of two sessions within one reconnect limit, the second not waiting a whole limit of its own', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const long = (): RunScript => ({ steps: Array.from({ length: 60 }, () => ({ status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Working' }] })) })
      const fake = yield* fakeWithProject(repository, { runs: [long(), long()], waitMs: 200 })
      const talking = new Set<string>()
      let stoppedAt = 0
      const answeredAt = new Map<number, number>()
      const lines = yield* converse(withVariables(fake, { T3_LINEAR_RECONNECT_SECONDS: '3' }), [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (line.id === 2) return [sessionNew(3, repository.main), prompt(10, String(line.result?.['sessionId']), ['Work.'])]
        if (line.id === 3) return [prompt(11, String(line.result?.['sessionId']), ['Work.'])]
        if (line.id === 10 || line.id === 11) answeredAt.set(line.id, Date.now())
        if (line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          talking.add(String(line.params['sessionId']))
          if (talking.size === 2 && stoppedAt === 0) {
            stoppedAt = Date.now()
            void fake.stop()
          }
        }
        return []
      })
      expect(stoppedAt).toBeGreaterThan(0)
      expect(texts(lines).filter((text) => text === STOPPED)).toHaveLength(2)
      expect(answer(lines, 10)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(answer(lines, 11)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(Math.max(...answeredAt.values()) - stoppedAt).toBeLessThan(4_500)
    }).pipe(Effect.provide(platform)), 30_000)
})

describe('closing after signing in again', () => {
  it.scopedLive('closes a session that signed in again while its prompt runs, revoking every token and making no more', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const running: RunScript = { steps: [{ status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Working' }] }] }
      const fake = yield* fakeWithProject(repository, { runs: [running], waitMs: 200 })
      let dropped = false
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) return [prompt(3, sessionId, ['Work.'])]
        if (!dropped && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          dropped = true
          fake.liveTokens.clear()
          later(close(4, String(line.params['sessionId'])), 1_500)
        }
        return []
      })
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(answer(lines, 4)?.result).toStrictEqual({})
      expect(fake.issuedTokens).toHaveLength(2)
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 30_000)
})
