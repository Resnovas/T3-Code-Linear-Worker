/**
 * @file tests/src/acp/foreign.spec.ts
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
import { PLACEHOLDER_TITLE, sessionIdFor } from '../../../src/acp/prompt.js'
import { backgroundOf, closeRunCall, NO_BACKGROUND, openRunCall, waitCallId } from '../../../src/acp/watch.js'
import {
  answer,
  callsTo,
  cancel,
  close,
  converse,
  fakeWithProject,
  initialize,
  type Line,
  type Message,
  opened,
  prompt,
  resume,
  sessionNew,
  toolCancel,
  updates,
  withVariables,
} from '../../support/conversation.js'
import type { FakeT3 } from '../../support/fake-t3.js'
import type { RunScript } from '../../support/fake-threads.js'
import { makeRepository } from '../../support/git.js'
import { platform } from '../../support/platform.js'

// Runs started in T3 Code, not by a Linear prompt, against the fake T3: the
// session watches its thread between prompts and shows such a run as a turn
// of its own, holding the worker's turn open with one tool call. A run that
// waits in T3 is reported as background work until it goes on. The worker
// side copies what Linear's worker does: it stays connected between prompts,
// sends `session/cancel` for Stop and `tool_call/cancel` to stop reported
// background work, only when its task offers a stop. Every value is synthetic.

const THREAD = 'thr-synthetic-1'
const SESSION = sessionIdFor(THREAD)
const WATCH = { T3_LINEAR_WATCH_SECONDS: '0.05' }

/** A short run started in T3: a command, then a reply. */
const shortRun = (prefix: string, reply: string): RunScript => ({
  steps: [
    { status: 'running', items: [{ itemId: prefix + '-c1', type: 'command_execution', status: 'running', text: '$ ls\n' }] },
    {
      status: 'completed',
      items: [
        { itemId: prefix + '-c1', type: 'command_execution', status: 'completed', text: '$ ls\nlogs' },
        { itemId: prefix + '-a1', type: 'assistant_message', status: 'completed', text: reply },
      ],
    },
  ],
})

/** A run started in T3 that keeps going until something else ends it. */
const longRun = (prefix: string): RunScript => ({
  steps: [
    { status: 'running', items: [{ itemId: prefix + '-a1', type: 'assistant_message', status: 'running', text: 'Working' }] },
    ...Array.from({ length: 2000 }, () => ({ status: 'running' })),
  ],
})

/** A run started in T3 that runs a command and keeps going until something else ends it. */
const longCommand = (prefix: string): RunScript => ({
  steps: [
    { status: 'running', items: [{ itemId: prefix + '-c1', type: 'command_execution', status: 'running', text: '$ make test\n' }] },
    ...Array.from({ length: 2000 }, () => ({ status: 'running' })),
  ],
})

/** A run started in T3 that waits for an approval there, then finishes once given it. */
const approvalRun = (prefix: string): RunScript => ({
  steps: [
    { status: 'running', items: [{ itemId: prefix + '-c1', type: 'command_execution', status: 'running', text: '$ rm -r build\n' }] },
    { status: 'waiting', approval: true },
    { status: 'completed', items: [{ itemId: prefix + '-c1', type: 'command_execution', status: 'completed', text: '$ rm -r build\nremoved' }, { itemId: prefix + '-a1', type: 'assistant_message', status: 'completed', text: 'Approved and done.' }] },
  ],
})

/** A one-pixel PNG header, enough for the bridge to send it as an image. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x01, 0x02, 0x03])

/** A prompt with these content blocks. */
const withBlocks = (id: number, sessionId: string, blocks: ReadonlyArray<unknown>): Message => ({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: blocks } })

/** What Linear's worker makes of `capabilities`: nothing when it is not an object, else whether it offers a cancel. */
const offersCancel = (capabilities: unknown): boolean | undefined => {
  if (typeof capabilities !== 'object' || capabilities === null || Array.isArray(capabilities)) return undefined
  if (!Object.hasOwn(capabilities, 'cancel')) return false
  const cancel = (capabilities as Record<string, unknown>)['cancel']
  return cancel !== false && cancel !== null && cancel !== undefined
}

/** A background task as Linear's worker shows it. */
interface WorkerTask {
  readonly label: string
  readonly canStop: boolean
}

/**
 * Linear's worker's view of background work, kept as its bundle keeps it:
 * every tool call is cached with its label and whether it may be stopped
 * until a final status drops it, and a `state_update` entry takes the cached
 * tool call's label and stop first, then its own.
 */
const workerTasks = () => {
  const cached = new Map<string, WorkerTask>()
  const tasks = new Map<string, WorkerTask>()
  const see = (line: Line) => {
    const update = line.params?.update
    if (update === undefined) return
    const kind = update['sessionUpdate']
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const id = String(update['toolCallId'])
      const prior = cached.get(id)
      const command = (update['rawInput'] as { command?: unknown } | undefined)?.command
      const label = typeof update['title'] === 'string' ? update['title'] : typeof command === 'string' ? command : prior?.label ?? 'Background task'
      const canStop = offersCancel(update['capabilities']) ?? prior?.canStop ?? false
      if (['completed', 'failed', 'cancelled'].includes(String(update['status']))) {
        cached.delete(id)
        tasks.delete(id)
      } else cached.set(id, { label, canStop })
    }
    if (kind === 'state_update' && Array.isArray(update['background'])) {
      tasks.clear()
      for (const entry of update['background'] as ReadonlyArray<Record<string, unknown>>) {
        const id = String(entry['toolCallId'])
        const prior = cached.get(id)
        tasks.set(id, { label: prior?.label ?? (typeof entry['title'] === 'string' ? entry['title'] : 'Background task'), canStop: prior?.canStop ?? offersCancel(entry['capabilities']) ?? false })
      }
    }
  }
  return { see, tasks }
}

/** The run's tool call, as the session names it. */
const callOf = (runId: string) => 't3-run-' + runId

/** Tells whether a line is the update that closes a tool call. */
const closes = (line: Line, toolCallId: string) =>
  line.params?.update?.['sessionUpdate'] === 'tool_call_update' && line.params.update['toolCallId'] === toolCallId && typeof line.params.update['status'] === 'string' && line.params.update['status'] !== 'in_progress'

/** Tells whether a line is the update that opens a tool call. */
const opens = (line: Line, toolCallId: string) => line.params?.update?.['sessionUpdate'] === 'tool_call' && line.params.update['toolCallId'] === toolCallId

/** The position of the first line that matches. */
const indexOf = (lines: ReadonlyArray<Line>, matches: (line: Line) => boolean) => lines.findIndex(matches)

/** The lines after the answer to a request. */
const after = (lines: ReadonlyArray<Line>, id: number) => lines.slice(lines.findIndex((line) => line.id === id && line.method === undefined) + 1)

/** The text of each message chunk. */
const texts = (lines: ReadonlyArray<Line>) =>
  updates(lines).filter((update) => update?.['sessionUpdate'] === 'agent_message_chunk').map((update) => (update?.['content'] as { text: string }).text)

/** Every update for the run tool calls the session opened. */
const runCalls = (lines: ReadonlyArray<Line>) => updates(lines).filter((update) => String(update?.['toolCallId'] ?? '').startsWith('t3-run-'))

/** The thread's title in the fake. */
const titleOf = (fake: FakeT3) => fake.t3.threads.get(THREAD)?.title ?? ''

/** Ends the thread's current run in T3 itself, as stopping it there does. */
const endInT3 = (fake: FakeT3) => {
  const thread = fake.t3.threads.get(THREAD)
  if (thread !== undefined) thread.runStatus = 'completed'
}

describe('runs started in T3 Code between Linear prompts', () => {
  it.scopedLive('shows the run as one turn: its tool call, its activity, then the quote and the reply, all closed', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (opened(line) !== undefined) return [prompt(3, SESSION, ['Hello.'])]
        if (line.id === 3) fake.t3.startForeignRun(THREAD, { text: 'Check the logs.', script: shortRun('f', 'The logs are clean.') })
        if (closes(line, callOf('run-foreign-1'))) return [close(4, SESSION)]
        return []
      }, { openWhile: (lines) => answer(lines, 4) === undefined })
      const shown = updates(after(lines, 3))
      const call = callOf('run-foreign-1')
      expect(shown[0]).toStrictEqual(openRunCall(call))
      // The open tool call holds the worker's turn: no background work is reported while it is shown.
      expect(shown.map((update) => update?.['sessionUpdate'])).toStrictEqual(['tool_call', 'tool_call', 'tool_call_update', 'agent_message_chunk', 'tool_call_update'])
      expect(texts(after(lines, 3))).toStrictEqual(['Message typed in T3 Code:\n\n> Check the logs.\n\nThe logs are clean.'])
      expect(shown.at(-1)).toStrictEqual(closeRunCall(call, 'completed'))
      expect(lines.filter((line) => line.method === 'elicitation/create')).toHaveLength(0)
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(0)
      expect(answer(lines, 4)?.result).toStrictEqual({})
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('shows two runs one after the other, each with its own tool call and quote', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (opened(line) !== undefined) return [prompt(3, SESSION, ['Hello.'])]
        if (line.id === 3) {
          fake.t3.startForeignRun(THREAD, { text: 'First.', script: shortRun('f', 'One done.') })
          fake.t3.startForeignRun(THREAD, { text: 'Second.', createdBy: 'agent', creationSource: 'mcp', script: shortRun('g', 'Two done.') })
        }
        if (closes(line, callOf('run-foreign-2'))) return [close(4, SESSION)]
        return []
      }, { openWhile: (lines) => answer(lines, 4) === undefined })
      const first = callOf('run-foreign-1')
      const second = callOf('run-foreign-2')
      const order = [
        indexOf(lines, (line) => opens(line, first)),
        indexOf(lines, (line) => closes(line, first)),
        indexOf(lines, (line) => opens(line, second)),
        indexOf(lines, (line) => closes(line, second)),
      ]
      expect(order.every((position, index) => position > (order[index - 1] ?? 0))).toBe(true)
      expect(runCalls(lines)).toStrictEqual([openRunCall(first), closeRunCall(first, 'completed'), openRunCall(second), closeRunCall(second, 'completed')])
      expect(texts(after(lines, 3))).toStrictEqual([
        'Message typed in T3 Code:\n\n> First.\n\nOne done.',
        'Message sent to the T3 thread:\n\n> Second.\n\nTwo done.',
      ])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('never shows or quotes the session\'s own runs again, but quotes a person who steers one from T3', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const own: RunScript = {
        steps: [
          {
            status: 'running',
            items: [
              { itemId: 'o-a1', type: 'assistant_message', status: 'completed', text: 'Looking.' },
              { itemId: 'o-u1', type: 'user_message', status: 'completed', text: 'Also check Safari.', createdBy: 'user', creationSource: 'web' },
            ],
          },
          { status: 'completed', items: [{ itemId: 'o-a2', type: 'assistant_message', status: 'completed', text: 'Both browsers work.' }] },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [own] })
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) return [prompt(3, SESSION, ['Hello.'])]
        if (line.id === 3) later(prompt(4, SESSION, ['Again.']), 400)
        if (line.id === 4) later(close(5, SESSION), 400)
        return []
      })
      const turn = lines.slice(0, indexOf(lines, (line) => line.id === 3))
      expect(texts(turn)).toStrictEqual(['Looking.', 'Message typed in T3 Code:\n\n> Also check Safari.\n\nBoth browsers work.'])
      const between = lines.slice(indexOf(lines, (line) => line.id === 3) + 1, indexOf(lines, (line) => line.id === 4))
      expect(texts(between)).toStrictEqual(['Done.'])
      expect(updates(after(lines, 4))).toStrictEqual([])
      expect(runCalls(lines)).toStrictEqual([])
      expect(JSON.stringify(lines)).not.toContain('Hello.')
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('shows a run started in T3 during a Linear prompt inside that prompt\'s turn, before the prompt\'s own run', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { queueSends: true })
      const foreign: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'f-c1', type: 'command_execution', status: 'running', text: '$ ls\n' }] },
          { status: 'running' },
          { status: 'completed', items: [{ itemId: 'f-c1', type: 'command_execution', status: 'completed', text: '$ ls\nlogs' }, { itemId: 'f-a1', type: 'assistant_message', status: 'completed', text: 'Logs listed.' }] },
        ],
      }
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) {
          fake.t3.startForeignRun(THREAD, { text: 'List the logs.', script: foreign })
          return [prompt(3, SESSION, ['Hello.'])]
        }
        if (line.id === 3) later(close(4, SESSION), 400)
        return []
      })
      const turn = lines.slice(0, indexOf(lines, (line) => line.id === 3))
      // The quote stays with the T3 run's own reply; the reply to the Linear message is the prompt's own.
      expect(texts(turn)).toStrictEqual(['Message typed in T3 Code:\n\n> List the logs.\n\nLogs listed.', 'Done.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(updates(after(lines, 3))).toStrictEqual([])
      expect(runCalls(lines)).toStrictEqual([])
      expect(callsTo(fake, 't3_thread_send')).toHaveLength(1)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('goes on, in the next prompt\'s turn, with a run that waited for an approval in T3, and shows nothing of it twice', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { queueSends: true })
      const foreign: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'f-c1', type: 'command_execution', status: 'running', text: '$ rm -r build\n' }] },
          { status: 'waiting', approval: true },
          { status: 'completed', items: [{ itemId: 'f-c1', type: 'command_execution', status: 'completed', text: '$ rm -r build\nremoved' }, { itemId: 'f-a1', type: 'assistant_message', status: 'completed', text: 'Approved and done.' }] },
        ],
      }
      const call = callOf('run-foreign-1')
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) {
          fake.t3.startForeignRun(THREAD, { text: 'Clean the build.', script: foreign })
          return []
        }
        if (closes(line, call)) {
          // The user approves in T3 Code, then writes in Linear once the worker's turn has settled.
          fake.t3.approve(THREAD)
          later(prompt(3, SESSION, ['And then?']), 100)
        }
        if (line.id === 3) later(close(4, SESSION), 400)
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      const stretch = lines.slice(0, indexOf(lines, (line) => closes(line, call)) + 1)
      expect(texts(stretch)).toStrictEqual([
        'Message typed in T3 Code:\n\n> Clean the build.\n\nT3 Code is waiting for an approval or an answer in the T3 thread; answer it in T3 Code, and the rest of the run shows here.',
      ])
      expect(updates(stretch).at(-1)).toStrictEqual(closeRunCall(call, 'completed'))
      // The run that waits keeps the worker alive until the prompt's turn takes over.
      const turn = lines.slice(indexOf(lines, (line) => closes(line, call)) + 1, indexOf(lines, (line) => line.id === 3))
      expect(updates(turn).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([backgroundOf(waitCallId('run-foreign-1'), PLACEHOLDER_TITLE), NO_BACKGROUND])
      expect(texts(turn)).toStrictEqual(['Approved and done.', 'Done.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(runCalls(lines).filter((update) => update?.['sessionUpdate'] === 'tool_call')).toStrictEqual([openRunCall(call)])
      expect(updates(after(lines, 3))).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('finishes the run\'s turn before a prompt that reaches it mid-run, and reports no background work', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const foreign: RunScript = { steps: [...shortRun('f', 'Finished in T3.').steps.slice(0, 1), ...Array.from({ length: 40 }, () => ({ status: 'running' })), ...shortRun('f', 'Finished in T3.').steps.slice(1)] }
      const call = callOf('run-foreign-1')
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Tidy up.', script: foreign })
        // The worker holds a prompt until its turn settles; a settle race can still deliver one mid-run.
        if (opens(line, call)) return [prompt(3, SESSION, ['Meanwhile.'])]
        if (line.id === 3) later(close(4, SESSION), 300)
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      const closed = indexOf(lines, (line) => closes(line, call))
      const reply = indexOf(lines, (line) => (line.params?.update?.['content'] as { text?: string } | undefined)?.text === 'Done.')
      expect(closed).toBeGreaterThan(indexOf(lines, (line) => opens(line, call)))
      expect(closed).toBeLessThan(reply)
      expect(reply).toBeLessThan(indexOf(lines, (line) => line.id === 3))
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([])
      expect(texts(lines).filter((text) => text.includes('> Tidy up.'))).toHaveLength(1)
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('runs started in T3 Code that wait or restart', () => {
  it.scopedLive('shows the rest of a run that waited for an approval in T3 as a turn of its own once it goes on', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const foreign: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'f-c1', type: 'command_execution', status: 'running', text: '$ rm -r build\n' }] },
          { status: 'waiting', approval: true },
          { status: 'completed', items: [{ itemId: 'f-c1', type: 'command_execution', status: 'completed', text: '$ rm -r build\nremoved' }, { itemId: 'f-a1', type: 'assistant_message', status: 'completed', text: 'Approved and done.' }] },
        ],
      }
      const first = callOf('run-foreign-1')
      const second = first + '-2'
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Clean the build.', script: foreign })
        if (line.params?.update?.['sessionUpdate'] === 'state_update' && (line.params.update['background'] as ReadonlyArray<unknown>).length > 0) fake.t3.approve(THREAD)
        if (closes(line, second)) return [close(3, SESSION)]
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      expect(runCalls(lines)).toStrictEqual([openRunCall(first), closeRunCall(first, 'completed'), openRunCall(second), closeRunCall(second, 'completed')])
      // The step still open when the run stopped to wait closes as failed, as a Linear prompt's does.
      const stretch = lines.slice(0, indexOf(lines, (line) => closes(line, first)) + 1)
      expect(updates(stretch).find((update) => update?.['toolCallId'] === 'f-c1' && update['sessionUpdate'] === 'tool_call_update')?.['status']).toBe('failed')
      // While it waits, the run is reported as background work under an id no tool call used, which the worker may stop.
      const between = lines.slice(indexOf(lines, (line) => closes(line, first)) + 1, indexOf(lines, (line) => opens(line, second)))
      expect(updates(between)).toStrictEqual([backgroundOf(waitCallId('run-foreign-1'), titleOf(fake)), NO_BACKGROUND])
      const rest = lines.slice(indexOf(lines, (line) => opens(line, second)))
      expect(texts(rest)).toStrictEqual(['Approved and done.'])
      // The step left open is read again and shown with its outcome.
      expect(updates(rest).filter((update) => update?.['toolCallId'] === 'f-c1').map((update) => update?.['status'] ?? update?.['sessionUpdate'])).toStrictEqual(['in_progress', 'completed'])
      expect(updates(rest).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([])
      expect(texts(lines).filter((text) => text.includes('> Clean the build.'))).toHaveLength(1)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('follows a run that T3 restarts under a new id, in the same tool call', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const foreign: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'f-a1', type: 'assistant_message', status: 'completed', text: 'Starting.' }] },
          { status: 'running', restartAs: 'run-foreign-1b' },
          { status: 'completed', items: [{ itemId: 'f-a2', type: 'assistant_message', status: 'completed', text: 'After the restart.' }] },
        ],
      }
      const call = callOf('run-foreign-1')
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Go.', script: foreign })
        if (closes(line, call)) return [close(3, SESSION)]
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      expect(runCalls(lines)).toStrictEqual([openRunCall(call), closeRunCall(call, 'completed')])
      expect(texts(lines)).toStrictEqual(['Starting.', 'Message typed in T3 Code:\n\n> Go.\n\nAfter the restart.'])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('reads past items that start no run while it waits, once, and the next prompt starts after them', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const again: RunScript = { steps: [{ status: 'completed', items: [{ itemId: 'a-again', type: 'assistant_message', status: 'completed', text: 'Done again.' }] }] }
      const fake = yield* fakeWithProject(repository, { runs: [shortRun('o', 'Done.'), again] })
      let checkpoint = -1
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) return [prompt(3, SESSION, ['Hello.'])]
        if (line.id === 3) {
          const thread = fake.t3.threads.get(THREAD)
          checkpoint = thread?.items.length ?? -1
          thread?.items.push({ position: checkpoint, itemId: 'checkpoint-1', runId: null, type: 'checkpoint', status: 'completed', title: null, text: null, messageId: null, createdBy: null, creationSource: null })
          later(prompt(4, SESSION, ['Again.']), 600)
        }
        if (line.id === 4) later(close(5, SESSION), 100)
        return []
      })
      const reads = callsTo(fake, 't3_thread_read').filter((args) => typeof args['afterPosition'] === 'number')
      const afterCheckpoint = reads.findIndex((args) => args['afterPosition'] === checkpoint)
      expect(afterCheckpoint).toBeGreaterThan(-1)
      // About a dozen looks while it waits, but the activity before the checkpoint is read only by the prompt and once by the watcher.
      expect(reads.filter((args) => args['afterPosition'] === checkpoint - 1).length).toBeLessThanOrEqual(3)
      expect(reads.slice(afterCheckpoint).every((args) => Number(args['afterPosition']) >= checkpoint)).toBe(true)
      expect(texts(after(lines, 3))).toStrictEqual(['Done again.'])
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('stopping in Linear', () => {
  it.scopedLive('cancels the run\'s tool call without interrupting T3, failing its open steps first, then shows nothing until the next prompt, which starts at the thread\'s end', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const call = callOf('run-foreign-1')
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Run the suite.', script: longCommand('f') })
        if (opens(line, 'f-c1')) return [cancel(SESSION), cancel(SESSION)]
        if (closes(line, call)) {
          // The run ends in T3 and another one starts there while the session is muted.
          setTimeout(() => {
            endInT3(fake)
            fake.t3.startForeignRun(THREAD, { text: 'Not shown.', script: shortRun('g', 'Hidden.') })
          }, 50)
          later(prompt(3, SESSION, ['Next.']), 400)
        }
        if (line.id === 3) later(close(4, SESSION), 300)
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      expect(runCalls(lines)).toStrictEqual([openRunCall(call), closeRunCall(call, 'cancelled')])
      const closed = indexOf(lines, (line) => closes(line, call))
      // The worker settles its turn only once no tool call is open, so the step closes before the run's call.
      const step = indexOf(lines, (line) => closes(line, 'f-c1'))
      expect(step).toBeGreaterThan(-1)
      expect(step).toBeLessThan(closed)
      expect(lines[step]?.params?.update?.['status']).toBe('failed')
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([])
      expect(texts(lines.slice(closed + 1, indexOf(lines, (line) => line.id === 3)))).toStrictEqual(['Done.'])
      expect(JSON.stringify(lines)).not.toContain('Not shown.')
      expect(JSON.stringify(lines)).not.toContain('Hidden.')
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(0)
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(updates(after(lines, 3))).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('shows nothing of a run when a Stop comes while the watcher is still finding it', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      let send: ((message: Message, delayMs: number) => void) | undefined
      let armed = false
      let held = false
      // The watcher's read of the thread's activity is held, and the Stop comes meanwhile.
      const fake = yield* fakeWithProject(repository, {
        intercept: (name, args) => {
          if (!armed || held || name !== 't3_thread_read' || typeof args['afterPosition'] !== 'number') return undefined
          held = true
          send?.(cancel(SESSION), 0)
          return new Promise<void>((resolve) => setTimeout(resolve, 300))
        },
      })
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        send = later
        if (opened(line) !== undefined) {
          armed = true
          fake.t3.startForeignRun(THREAD, { text: 'Check the logs.', script: shortRun('f', 'The logs are clean.') })
          later(close(3, SESSION), 1500)
        }
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      expect(held).toBe(true)
      expect(runCalls(lines)).toStrictEqual([])
      expect(updates(lines)).toStrictEqual([])
      expect(JSON.stringify(lines)).not.toContain('Check the logs.')
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('starts the next prompt at the thread\'s end after a Stop even when its first read of the thread fails', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      let refuse = false
      // The prompt's first read of the thread fails once, with an error that is not a lost connection.
      const fake = yield* fakeWithProject(repository, {
        intercept: (name, args) => {
          if (!refuse || name !== 't3_thread_read' || args['afterPosition'] !== undefined || args['itemId'] !== undefined) return undefined
          refuse = false
          return 'orchestration_error'
        },
      })
      const call = callOf('run-foreign-1')
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Run the suite.', script: longRun('f') })
        if (opens(line, call)) return [cancel(SESSION)]
        if (closes(line, call)) {
          setTimeout(() => {
            endInT3(fake)
            fake.t3.startForeignRun(THREAD, { text: 'Not shown.', script: shortRun('g', 'Hidden.') })
            refuse = true
          }, 50)
          later(prompt(3, SESSION, ['Next.']), 400)
        }
        if (line.id === 3) later(close(4, SESSION), 300)
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      expect(refuse).toBe(false)
      expect(JSON.stringify(lines)).not.toContain('Not shown.')
      expect(JSON.stringify(lines)).not.toContain('Hidden.')
      expect(texts(lines.slice(indexOf(lines, (line) => closes(line, call)) + 1))).toStrictEqual(['Done.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('after a Stop during a prompt shows nothing of a run started in T3 until the next prompt, and nothing of it then', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [longRun('o')] })
      let stopped = false
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) return [prompt(3, SESSION, ['Start.'])]
        if (!stopped && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          stopped = true
          return [cancel(SESSION)]
        }
        if (line.id === 3) {
          fake.t3.startForeignRun(THREAD, { text: 'Typed after the Stop.', script: shortRun('f', 'Not relayed.') })
          later(prompt(4, SESSION, ['Next.']), 400)
        }
        if (line.id === 4) later(close(5, SESSION), 300)
        return []
      })
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(texts(after(lines, 3))).toStrictEqual(['Done.'])
      expect(runCalls(lines)).toStrictEqual([])
      expect(JSON.stringify(lines)).not.toContain('Typed after the Stop.')
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(1)
      expect(answer(lines, 4)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(updates(after(lines, 4))).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('leaves a run started in T3 going when a Linear message with an image is put into it, and a Stop comes', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      let stopped = false
      // A long interval: the prompt, not the watcher, meets the run.
      const lines = yield* converse(withVariables(fake, { T3_LINEAR_WATCH_SECONDS: '30' }), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) {
          fake.t3.startForeignRun(THREAD, { text: 'Look at the build.', script: longRun('f') })
          return [withBlocks(3, SESSION, [{ type: 'text', text: 'See the screenshot.' }, { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }])]
        }
        if (!stopped && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          stopped = true
          return [cancel(SESSION)]
        }
        if (line.id === 3) later(close(4, SESSION), 200)
        return []
      })
      const sent = callsTo(fake, 't3_thread_send_attachments')
      expect(sent).toHaveLength(1)
      // T3 put the message into the run it had going, and named that run.
      expect(fake.t3.threads.get(THREAD)?.items.filter((item) => item.text === 'See the screenshot.').map((item) => item.runId)).toStrictEqual(['run-foreign-1'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(0)
      expect(texts(lines).join('')).not.toContain('See the screenshot.')
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('refuses a send of attachments with arguments T3 does not take, as T3 does', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const refused = yield* Effect.promise(() => Promise.resolve(fake.t3.handle('t3_thread_send_attachments', { threadId: THREAD, mode: 'queue', attachments: [] })))
      expect(refused).toStrictEqual({ rpcError: { code: -32602, message: "Invalid parameters for tool 't3_thread_send_attachments': Unknown arguments mode" } })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('stops a run that waits in T3 when the worker asks: mutes, clears the report, and leaves T3 alone', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const call = callOf('run-foreign-1')
      const waiting = waitCallId('run-foreign-1')
      const worker = workerTasks()
      let offered: WorkerTask | undefined
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        worker.see(line)
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Clean the build.', script: approvalRun('f') })
        if (offered === undefined && line.params?.update?.['sessionUpdate'] === 'state_update' && worker.tasks.has(waiting)) {
          offered = worker.tasks.get(waiting)
          // The worker sends the request only for a task it shows a stop for.
          if (offered?.canStop === true) return [toolCancel(3, SESSION, waiting), toolCancel(4, 'thr-unknown', waiting), { jsonrpc: '2.0', id: 5, method: 'tool_call/cancel', params: { sessionId: SESSION } }]
        }
        if (line.id === 3) {
          setTimeout(() => {
            fake.t3.approve(THREAD)
            fake.t3.startForeignRun(THREAD, { text: 'Not shown.', script: shortRun('g', 'Hidden.') })
          }, 50)
          later(close(6, SESSION), 400)
        }
        return []
      }, { openWhile: (lines) => answer(lines, 6) === undefined })
      expect(offered).toStrictEqual({ label: 'T3 Code run in ' + titleOf(fake), canStop: true })
      expect(answer(lines, 3)?.result).toStrictEqual({})
      expect(answer(lines, 4)?.error?.code).toBe(-32602)
      expect(answer(lines, 5)?.error?.code).toBe(-32602)
      expect(worker.tasks.size).toBe(0)
      expect(runCalls(lines)).toStrictEqual([openRunCall(call), closeRunCall(call, 'completed')])
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([backgroundOf(waiting, titleOf(fake)), NO_BACKGROUND])
      expect(JSON.stringify(lines)).not.toContain('Approved and done.')
      expect(JSON.stringify(lines)).not.toContain('Not shown.')
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(0)
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('background work as Linear\'s worker sees it', () => {
  it('offers a stop only for an entry that no open tool call shares', () => {
    const asUpdate = (update: Record<string, unknown>) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: SESSION, update } }) as Line
    // An entry that reuses the open run call's id takes that call's cached stop, which is none.
    const shared = workerTasks()
    for (const update of [openRunCall(callOf('run-foreign-1')), backgroundOf(callOf('run-foreign-1'), 'Synthetic thread')]) shared.see(asUpdate(update))
    expect(shared.tasks.get(callOf('run-foreign-1'))?.canStop).toBe(false)
    // The entry for a run that waits has an id of its own, so its own capabilities count.
    const own = workerTasks()
    for (const update of [openRunCall(callOf('run-foreign-1')), closeRunCall(callOf('run-foreign-1'), 'completed'), backgroundOf(waitCallId('run-foreign-1'), 'Synthetic thread')]) own.see(asUpdate(update))
    expect(own.tasks.get(waitCallId('run-foreign-1'))).toStrictEqual({ label: 'T3 Code run in Synthetic thread', canStop: true })
  })
})

describe('late requests to stop background work', () => {
  it.scopedLive('clears the report when nothing is relayed any more, and leaves a prompt alone', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const own: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'o-a1', type: 'assistant_message', status: 'completed', text: 'Looking.' }] },
          { status: 'running' },
          { status: 'running' },
          { status: 'completed', items: [{ itemId: 'o-a2', type: 'assistant_message', status: 'completed', text: 'Found it.' }] },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [own] })
      let asked = false
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) return [toolCancel(3, SESSION, waitCallId('run-gone'))]
        if (line.id === 3) return [prompt(4, SESSION, ['Start.'])]
        if (!asked && line.params?.update?.['sessionUpdate'] === 'agent_message_chunk') {
          asked = true
          return [toolCancel(5, SESSION, waitCallId('run-gone'))]
        }
        if (line.id === 4) {
          // The session is not muted: a run started in T3 after the prompt is shown.
          fake.t3.startForeignRun(THREAD, { text: 'After the prompt.', script: shortRun('f', 'Shown.') })
          later(close(6, SESSION), 1500)
        }
        return []
      })
      expect(answer(lines, 3)?.result).toStrictEqual({})
      expect(answer(lines, 5)?.result).toStrictEqual({})
      expect(updates(lines.slice(0, indexOf(lines, (line) => line.id === 3)))).toStrictEqual([NO_BACKGROUND])
      const prompted = lines.slice(indexOf(lines, (line) => line.id === 3), indexOf(lines, (line) => line.id === 4))
      expect(updates(prompted).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([])
      expect(texts(prompted)).toStrictEqual(['Looking.', 'Found it.'])
      expect(answer(lines, 4)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(runCalls(lines)).toStrictEqual([openRunCall(callOf('run-foreign-1')), closeRunCall(callOf('run-foreign-1'), 'completed')])
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(0)
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('ending a relay', () => {
  it.scopedLive('closes the run\'s tool call when the session closes mid-run, with no background work to clear', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const call = callOf('run-foreign-1')
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Run the suite.', script: longRun('f') })
        if (opens(line, call)) later(close(3, SESSION), 300)
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      const closing = updates(lines.slice(0, indexOf(lines, (line) => line.id === 3)))
      expect(closing.at(-1)).toStrictEqual(closeRunCall(call, 'failed'))
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([])
      expect(texts(lines)).toStrictEqual(['Working', 'Message typed in T3 Code:\n\n> Run the suite.\n\nThe relay of this T3 run stopped; the run may still be going in T3.'])
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('clears the report of a run that waits in T3 when the session closes', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Clean the build.', script: approvalRun('f') })
        if (line.params?.update?.['sessionUpdate'] === 'state_update' && (line.params.update['background'] as ReadonlyArray<unknown>).length > 0) return [close(3, SESSION)]
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([backgroundOf(waitCallId('run-foreign-1'), titleOf(fake)), NO_BACKGROUND])
      expect(answer(lines, 3)?.result).toStrictEqual({})
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('closes the run\'s tool call with one sentence when T3 stops answering mid-run', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const call = callOf('run-foreign-1')
      const lines = yield* converse(withVariables(fake, { ...WATCH, T3_LINEAR_RECONNECT_SECONDS: '1' }), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Run the suite.', script: longRun('f') })
        if (opens(line, call)) void fake.stop()
        // The watcher's looks at the thread fail while T3 is gone, and are let go.
        if (closes(line, call)) later(close(3, SESSION), 1500)
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      expect(runCalls(lines)).toStrictEqual([openRunCall(call), closeRunCall(call, 'failed')])
      expect(texts(lines).join('')).toContain('T3 Code stopped answering; the run may still be going in T3.')
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('reports no background work to a worker that does not take it', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const call = callOf('run-foreign-1')
      const opening = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } } }
      const lines = yield* converse(withVariables(fake, WATCH), [opening, sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) fake.t3.startForeignRun(THREAD, { text: 'Clean the build.', script: approvalRun('f') })
        // The run waits in T3 after this; a worker that takes background work would have it reported by now.
        if (closes(line, call)) later(close(3, SESSION), 400)
        return []
      }, { openWhile: (lines) => answer(lines, 3) === undefined })
      expect(runCalls(lines)).toStrictEqual([openRunCall(call), closeRunCall(call, 'completed')])
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'state_update')).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('resuming a session', () => {
  it.scopedLive('never shows a run that was on the thread when the session was resumed', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const lines = yield* converse(withVariables(fake, WATCH), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) return [close(3, SESSION)]
        if (line.id === 3) {
          // A run starts in T3 while no session is open, and the session is resumed while it goes.
          fake.t3.startForeignRun(THREAD, { text: 'Before the resume.', script: longRun('f') })
          return [resume(4, SESSION, repository.main)]
        }
        if (line.id === 4) {
          // A person steers that run from T3 after the resume.
          const thread = fake.t3.threads.get(THREAD)
          thread?.items.push({ position: thread.items.length, itemId: 'steer-t3', runId: 'run-foreign-1', type: 'user_message', status: 'completed', title: null, text: 'Also the docs.', messageId: 'msg-steer-t3', createdBy: 'user', creationSource: 'web' })
          later(close(5, SESSION), 600)
        }
        return []
      })
      expect(answer(lines, 4)?.error).toBeUndefined()
      expect(runCalls(lines)).toStrictEqual([])
      expect(JSON.stringify(lines)).not.toContain('Also the docs.')
      expect(JSON.stringify(lines)).not.toContain('Before the resume.')
    }).pipe(Effect.provide(platform)), 20_000)
})

describe('when not watching', () => {
  it.scopedLive('does nothing between prompts when T3_LINEAR_WATCH_SECONDS is 0', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { queueSends: true })
      const lines = yield* converse(withVariables(fake, { T3_LINEAR_WATCH_SECONDS: '0' }), [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (opened(line) !== undefined) return [prompt(3, SESSION, ['Hello.'])]
        if (line.id === 3) {
          fake.t3.startForeignRun(THREAD, { text: 'Not watched.', script: shortRun('f', 'Unseen.') })
          later(cancel(SESSION), 100)
          later(toolCancel(4, SESSION, callOf('run-foreign-1')), 200)
          later(close(5, SESSION), 400)
        }
        return []
      })
      expect(texts(lines)).toStrictEqual(['Done.'])
      expect(updates(after(lines, 3))).toStrictEqual([])
      expect(answer(lines, 4)?.error?.code).toBe(-32602)
      expect(callsTo(fake, 't3_thread_read').filter((args) => args['afterPosition'] !== undefined && Number(args['afterPosition']) > 0)).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('never watches from a model discovery session', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const discovery = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false } } } }
      const lines = yield* converse(withVariables(fake, WATCH), [discovery, { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: repository.main, mcpServers: [] } }], (line, _lines, later) => {
        if (line.id !== 2) return []
        const sessionId = String(line.result?.['sessionId'])
        later(cancel(sessionId), 100)
        later(toolCancel(3, sessionId, 't3-run-x'), 150)
        later(close(4, sessionId), 300)
        return []
      })
      expect(answer(lines, 3)?.error?.code).toBe(-32602)
      expect(updates(lines)).toStrictEqual([])
      expect(callsTo(fake, 't3_thread_read')).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 20_000)
})
