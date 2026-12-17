/**
 * @file tests/src/acp/done.spec.ts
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
import { ConfigProvider, Effect, Scope } from 'effect'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { archivedWorktrees, readWorkerSessions, sessionsToSettle, settleDoneSessions } from '../../../src/acp/done.js'
import { sessionIdFor } from '../../../src/acp/prompt.js'
import { openLink } from '../../../src/reconnect.js'
import { makeFakeT3 } from '../../support/fake-t3.js'
import { platform } from '../../support/platform.js'

// Linear's worker log lines, in the shape it writes them.

const line = (fields: Record<string, string>): string => JSON.stringify({ level: 30, time: 1, ...fields })

describe('archivedWorktrees', () => {
  it('finds the worktree of a checkout retired because its session was archived', () => {
    const log = [
      line({ slotId: 's1', worktreeId: 'w1', reason: 'archived', msg: 'retired checkout deleted' }),
      line({ slotId: 's2', worktreeId: 'w2', reason: 'idle', msg: 'retired checkout deleted' }),
      line({ slotId: 'w3', reason: 'archived', msg: 'keeping assigned checkout with local changes or unpushed commits' }),
      line({ msg: 'closing idle agent' }),
      'not json "archived"',
    ].join('\n')
    expect([...archivedWorktrees(log)]).toEqual(['w1', 'w3'])
  })

  it('ignores an archived reason on any other message', () => {
    expect(archivedWorktrees(line({ worktreeId: 'w1', reason: 'archived', msg: 'something else' })).size).toBe(0)
  })
})

describe('sessionsToSettle', () => {
  it('picks the ACP sessions of archived worktrees not settled before, each once', () => {
    const sessions = [
      { worktreeId: 'w1', conversationId: 'a' },
      { worktreeId: 'w1', conversationId: 'a' },
      { worktreeId: 'w2', conversationId: 'b' },
      { worktreeId: 'w3', conversationId: 'c' },
      { worktreeId: 'w1', conversationId: undefined },
    ]
    expect(sessionsToSettle(sessions, new Set(['w1', 'w3']), new Set(['c']))).toEqual(['a'])
  })
})

// A synthetic Linear worker: its log and database under a test home folder.

const writeWorker = (home: string, log: ReadonlyArray<string>, sessions: ReadonlyArray<{ readonly worktreeId: string; readonly target: string; readonly conversationId: string }>): string => {
  mkdirSync(join(home, '.local', 'state', 'linear'), { recursive: true })
  writeFileSync(join(home, '.local', 'state', 'linear', 'local-coding-worker.log'), log.join('\n'))
  const folder = join(home, '.linear', 'local-coding-worker', 'database')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, 'worker.db')
  const database = new DatabaseSync(path)
  database.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, worktree_id TEXT, data TEXT NOT NULL DEFAULT \'{}\')')
  const insert = database.prepare('INSERT INTO sessions (id, worktree_id, data) VALUES (?, ?, ?)')
  sessions.forEach((session, index) => insert.run('s' + String(index), session.worktreeId, JSON.stringify({ conversation: { backend: 'acp', target: session.target, conversationId: session.conversationId } })))
  database.close()
  return path
}

describe('readWorkerSessions', () => {
  it.scoped('reads T3 sessions only, and none from a missing database', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const path = writeWorker(fake.home, [], [
        { worktreeId: 'w1', target: 't3', conversationId: 'a' },
        { worktreeId: 'w2', target: 'claude', conversationId: 'b' },
      ])
      expect(yield* readWorkerSessions(path)).toEqual([{ worktreeId: 'w1', conversationId: 'a' }])
      expect(yield* readWorkerSessions(join(fake.home, 'missing.db'))).toEqual([])
    }))
})

describe('settleDoneSessions', () => {
  const base = { projectId: 'project-demo', title: 'Session', modelSelection: null, runtimeMode: 'full-access', worktreePath: null }

  it.scopedLive('settles the thread of a session marked done once, and leaves open sessions alone', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ threads: { projects: [], threads: [{ ...base, threadId: 'thr-done' }, { ...base, threadId: 'thr-open' }] } })
      const state = join(fake.home, 'state')
      writeWorker(fake.home, [line({ worktreeId: 'w-done', reason: 'archived', msg: 'retired checkout deleted' })], [
        { worktreeId: 'w-done', target: 't3', conversationId: sessionIdFor('thr-done') },
        { worktreeId: 'w-open', target: 't3', conversationId: sessionIdFor('thr-open') },
      ])
      const config = ConfigProvider.orElse(ConfigProvider.fromMap(new Map([['T3_LINEAR_STATE_HOME', state]])), () => fake.config)
      yield* Effect.gen(function* () {
        const link = yield* openLink(yield* Scope.make(), yield* Effect.makeSemaphore(1))
        yield* settleDoneSessions(link)
        yield* settleDoneSessions(link)
      }).pipe(Effect.withConfigProvider(config))
      expect(fake.t3.threads.get('thr-done')?.settled).toBe(true)
      expect(fake.t3.threads.get('thr-open')?.settled).toBeUndefined()
      expect(fake.t3.calls.filter((call) => call.name === 't3_thread_organize')).toHaveLength(1)
      expect(JSON.parse(readFileSync(join(state, 'settled-sessions.json'), 'utf8'))).toEqual({ settled: [sessionIdFor('thr-done')] })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('settles nothing when turned off', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ threads: { projects: [], threads: [{ ...base, threadId: 'thr-done' }] } })
      writeWorker(fake.home, [line({ worktreeId: 'w1', reason: 'archived', msg: 'retired checkout deleted' })], [{ worktreeId: 'w1', target: 't3', conversationId: sessionIdFor('thr-done') }])
      const config = ConfigProvider.orElse(ConfigProvider.fromMap(new Map([['T3_LINEAR_SETTLE_DONE', 'off'], ['T3_LINEAR_STATE_HOME', join(fake.home, 'state')]])), () => fake.config)
      yield* Effect.gen(function* () {
        yield* settleDoneSessions(yield* openLink(yield* Scope.make(), yield* Effect.makeSemaphore(1)))
      }).pipe(Effect.withConfigProvider(config))
      expect(fake.t3.threads.get('thr-done')?.settled).toBeUndefined()
    }).pipe(Effect.provide(platform)), 20_000)
})
