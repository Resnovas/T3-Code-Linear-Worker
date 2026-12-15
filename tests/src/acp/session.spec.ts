/**
 * @file tests/src/acp/session.spec.ts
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
import { ConfigProvider, Effect, Fiber, Option, Queue, Stream } from 'effect'
import { runAgent } from '../../../src/acp/agent.js'
import { INSTRUCTIONS_NOTE, PLACEHOLDER_TITLE, sessionIdFor } from '../../../src/acp/prompt.js'
import { type FakeT3, makeFakeT3 } from '../../support/fake-t3.js'
import type { FakeThreadsOptions, RunScript } from '../../support/fake-threads.js'
import { makeRepository, type TempRepository } from '../../support/git.js'
import { platform } from '../../support/platform.js'

// Real Linear sessions against the fake T3: opening a thread for a folder,
// prompts relayed as session updates, cancel, resume and close. The worker's
// messages copy the shapes it sends; every value is synthetic.

/** Phrases the Linear worker reads as "signed out" or "session not found"; only the -32002 answer may carry the second. */
const FORBIDDEN = ['unknown session', 'authentication required', 'unauthenticated', 'not logged in']

interface Line {
  readonly id?: number | string
  readonly method?: string
  readonly params?: { readonly sessionId: string; readonly update: Record<string, unknown> }
  readonly result?: Record<string, unknown>
  readonly error?: { readonly code: number; readonly message: string }
}

type Message = Record<string, unknown>

const WORKER_CAPABILITIES = { subagents: {}, session: { cursors: {} }, elicitation: { form: {} } }
const WORKBENCH = [{ type: 'http', name: 'linear_workbench', url: 'http://127.0.0.1:9/mcp', headers: [] }]

const initialize = (id: number) => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: WORKER_CAPABILITIES } })
const sessionNew = (id: number, cwd: string) => ({ jsonrpc: '2.0', id, method: 'session/new', params: { cwd, mcpServers: WORKBENCH } })
const resume = (id: number, sessionId: string, cwd: string) => ({ jsonrpc: '2.0', id, method: 'session/resume', params: { sessionId, cwd, mcpServers: WORKBENCH } })
const prompt = (id: number, sessionId: string, texts: ReadonlyArray<string>) => ({
  jsonrpc: '2.0',
  id,
  method: 'session/prompt',
  params: { sessionId, prompt: texts.map((text) => ({ type: 'text', text })) },
})
const cancel = (sessionId: string) => ({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
const close = (id: number, sessionId: string) => ({ jsonrpc: '2.0', id, method: 'session/close', params: { sessionId } })
const setOption = (id: number, sessionId: string, configId: string, value: string) => ({ jsonrpc: '2.0', id, method: 'session/set_config_option', params: { sessionId, configId, value } })

const INSTRUCTIONS = 'Follow the house rules.\n\n'
const FIRST_INPUT = '/example-skill /second-skill\n\nContext: https://linear.example/issue/EX-1\n\nPlease fix the login bug.\nIt fails on Mondays.'

/** Adds environment variables in front of the fake's own. */
const withVariables = (fake: FakeT3, variables: Readonly<Record<string, string>>) =>
  ConfigProvider.orElse(ConfigProvider.fromMap(new Map(Object.entries(variables))), () => fake.config)

/**
 * Replays a conversation into the agent and collects every line it writes:
 * answers and session updates. `react` sees each line as it is written and
 * returns the next messages, or sends one after a delay with `later`;
 * standard input ends once every request is answered.
 */
const converse = (
  config: ConfigProvider.ConfigProvider,
  opening: ReadonlyArray<Message>,
  react: (line: Line, lines: ReadonlyArray<Line>, later: (message: Message, delayMs: number) => void) => ReadonlyArray<Message> = () => [],
) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Option.Option<string>>()
    const lines: Array<Line> = []
    let pending = 0
    const send = (message: Message) => {
      if (message['id'] !== undefined) pending += 1
      Queue.unsafeOffer(queue, Option.some(JSON.stringify(message) + '\n'))
    }
    const later = (message: Message, delayMs: number) => {
      if (message['id'] !== undefined) pending += 1
      setTimeout(() => {
        if (message['id'] !== undefined) pending -= 1
        send(message)
      }, delayMs)
    }
    for (const message of opening) send(message)
    const input = Stream.fromQueue(queue).pipe(Stream.takeWhile(Option.isSome), Stream.map((line) => line.value))
    yield* runAgent(input, (text) =>
      Effect.sync(() => {
        const line = JSON.parse(text) as Line
        lines.push(line)
        if (line.id !== undefined) pending -= 1
        for (const message of react(line, lines, later)) send(message)
        if (pending === 0) Queue.unsafeOffer(queue, Option.none())
      })).pipe(Effect.withConfigProvider(config))
    for (const line of lines) {
      for (const phrase of FORBIDDEN) expect(JSON.stringify(line).toLowerCase()).not.toContain(phrase)
      if (line.error !== undefined && line.error.code !== -32002) expect(line.error.message.toLowerCase()).not.toMatch(/session.*not found/)
    }
    return lines
  })

const answer = (lines: ReadonlyArray<Line>, id: number) => lines.find((line) => line.id === id)
const updates = (lines: ReadonlyArray<Line>) => lines.filter((line) => line.method === 'session/update').map((line) => line.params?.update)
const callsTo = (fake: FakeT3, name: string) => fake.t3.calls.filter((call) => call.name === name).map((call) => call.args)
const optionValues = (line: Line | undefined) =>
  Object.fromEntries(((line?.result?.['configOptions'] ?? []) as ReadonlyArray<{ id: string; currentValue: string }>).map((option) => [option.id, option.currentValue]))
const opened = (line: Line) => line.id === 2 ? String(line.result?.['sessionId']) : undefined

/** A fake T3 whose project list holds the repository's main checkout. */
const fakeWithProject = (repository: TempRepository, threads: Omit<FakeThreadsOptions, 'projects'> = {}) =>
  makeFakeT3({
    threads: {
      projects: [
        { id: 'project-archived', title: 'Old demo', workspaceRoot: repository.main, archivedAt: '2030-01-01T00:00:00.000Z' },
        { id: 'project-gone', title: 'Gone', workspaceRoot: repository.main + '-missing' },
        { id: 'project-demo', title: 'Demo', workspaceRoot: repository.main },
      ],
      ...threads,
    },
  })

/** A run that streams text, a thought, a command, a file change, a plan and an MCP tool. */
const streamingRun: RunScript = {
  steps: [
    { status: 'running', items: [{ itemId: 'r1', type: 'reasoning', status: 'running', text: 'Considering' }, { itemId: 'a1', type: 'assistant_message', status: 'running', text: 'The tests' }] },
    {
      status: 'running',
      items: [
        { itemId: 'a1', type: 'assistant_message', status: 'running', text: 'The tests pass' },
        { itemId: 'c1', type: 'command_execution', status: 'running', text: '$ npm test\n' },
        { itemId: 'f1', type: 'file_change', status: 'running', text: 'src/login.ts\n+1 -0\nexport const ok = true' },
      ],
    },
    {
      status: 'running',
      items: [
        { itemId: 'c1', type: 'command_execution', status: 'completed', text: '$ npm test\nall 12 tests passed' },
        { itemId: 'f1', type: 'file_change', status: 'completed', text: 'src/login.ts\n+1 -0\nexport const ok = true' },
        { itemId: 't1', type: 'todo_list', status: 'completed', text: 'Plan\n[completed] Reproduce\n[in_progress] Fix' },
        { itemId: 'd1', type: 'dynamic_tool', status: 'running', text: JSON.stringify({ toolName: 'docs_lookup', input: { query: 'login' }, output: null }) },
        { itemId: 'o1', type: 'assistant_message', status: 'completed', text: 'Not part of this run.', runId: 'run-elsewhere' },
      ],
    },
    {
      status: 'completed',
      items: [
        { itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'The tests pass.' },
        { itemId: 'a2', type: 'assistant_message', status: 'completed', text: 'All done. <!-- linear:status:quiet -->' },
      ],
    },
  ],
}

describe('real Linear sessions', () => {
  it.scopedLive('opens a thread in the checkout\'s project, forwards the instructions, renames it and relays a run', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [streamingRun], textCap: 16 })
      let liveWhileOpen = -1
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.mainSub)], (line) => {
        const sessionId = opened(line)
        if (sessionId !== undefined) {
          liveWhileOpen = fake.liveTokens.size
          return [cancel(sessionId), prompt(3, sessionId, [INSTRUCTIONS, FIRST_INPUT])]
        }
        if (line.id === 3) return [close(4, sessionIdFor('thr-synthetic-1'))]
        return []
      })

      const sessionId = sessionIdFor('thr-synthetic-1')
      expect(answer(lines, 2)?.result?.['sessionId']).toBe(sessionId)
      expect(optionValues(answer(lines, 2))).toStrictEqual({ model: 'alpha/alpha-large', effort: 'low' })
      expect(liveWhileOpen).toBe(1)
      const [launch] = callsTo(fake, 't3_thread_launch')
      expect(launch).toStrictEqual({
        projectId: 'project-demo',
        title: PLACEHOLDER_TITLE,
        runtimeMode: 'full-access',
        modelSelection: { instanceId: 'alpha', model: 'alpha-large', options: [{ id: 'reasoningEffort', value: 'low' }] },
        workspaceStrategy: { type: 'root' },
        clientRequestId: expect.any(String),
      })
      expect(callsTo(fake, 't3_project_create')).toHaveLength(0)
      expect(callsTo(fake, 't3_thread_configure')).toHaveLength(0)
      expect(callsTo(fake, 't3_thread_update')).toStrictEqual([{ threadId: 'thr-synthetic-1', action: 'rename', title: 'Please fix the login bug.' }])
      expect(callsTo(fake, 't3_thread_send')).toStrictEqual([{
        threadId: 'thr-synthetic-1',
        message: INSTRUCTIONS_NOTE + '\n\nFollow the house rules.\n\nContext: https://linear.example/issue/EX-1\n\nPlease fix the login bug.\nIt fails on Mondays.',
        mode: 'queue',
        clientRequestId: expect.any(String),
      }])

      expect(updates(lines)).toStrictEqual([
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking' } },
        { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'The tests' } },
        { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: ' pass' } },
        { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'npm test', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm test' } },
        { sessionUpdate: 'tool_call', toolCallId: 'f1', title: 'src/login.ts', kind: 'edit', status: 'in_progress', locations: [{ path: 'src/login.ts' }] },
        { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' },
        { sessionUpdate: 'tool_call_update', toolCallId: 'f1', status: 'completed' },
        { sessionUpdate: 'plan', entries: [{ content: 'Reproduce', status: 'completed' }, { content: 'Fix', status: 'in_progress' }] },
        { sessionUpdate: 'tool_call', toolCallId: 'd1', title: 'docs_lookup', kind: 'other', status: 'in_progress', rawInput: { query: 'login' } },
        { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: '.' } },
        { sessionUpdate: 'agent_message_chunk', messageId: 'a2', content: { type: 'text', text: 'All done. ' } },
        { sessionUpdate: 'tool_call_update', toolCallId: 'd1', status: 'completed' },
      ])
      for (const line of lines.filter((candidate) => candidate.method === 'session/update')) expect(line.params?.sessionId).toBe(sessionId)
      const result = lines.findIndex((line) => line.id === 3)
      expect(lines[result]?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(lines.slice(result + 1).filter((line) => line.method !== undefined)).toStrictEqual([])
      expect(answer(lines, 4)?.result).toStrictEqual({})
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('creates a project for a folder outside git, and finds one T3 already registered under another form', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* makeFakeT3({ threads: { projects: [] } })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.plain)])
      expect(answer(lines, 2)?.result?.['sessionId']).toBe(sessionIdFor('thr-synthetic-1'))
      expect(callsTo(fake, 't3_project_create')).toStrictEqual([{ title: 'Linear: plain', workspaceRoot: repository.real(repository.plain) }])
      expect(callsTo(fake, 't3_thread_launch')[0]).toMatchObject({ projectId: 'project-1', workspaceStrategy: { type: 'root' } })

      const registered = yield* makeFakeT3({ threads: { projects: [], createRegistersAndRefuses: true } })
      const again = yield* converse(registered.config, [initialize(1), sessionNew(2, repository.main)])
      expect(again[1]?.result?.['sessionId']).toBe(sessionIdFor('thr-synthetic-1'))
      expect(callsTo(registered, 't3_thread_launch')[0]).toMatchObject({ projectId: 'project-1' })

      const refusing = yield* makeFakeT3({ threads: { projects: [], refuseTools: { t3_project_create: 'orchestration_error' } } })
      const refused = yield* converse(refusing.config, [initialize(1), sessionNew(2, repository.main)])
      expect(refused[1]?.error).toStrictEqual({ code: -32603, message: 'T3 Code refused the tool t3_project_create: T3 refused the synthetic t3_project_create call.' })
      expect(refusing.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('launches a worktree session in the main checkout\'s project, on that worktree', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      yield* converse(fake.config, [initialize(1), sessionNew(2, repository.worktreeSub)])
      expect(callsTo(fake, 't3_thread_launch')[0]).toMatchObject({
        projectId: 'project-demo',
        workspaceStrategy: { type: 'existing_worktree', worktreePath: repository.real(repository.worktree) },
      })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('reuses an empty placeholder thread in the same place instead of launching, and switches its model first', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const model = { instanceId: 'beta', model: 'beta-two', options: [] }
      const base = { projectId: 'project-demo', title: PLACEHOLDER_TITLE, modelSelection: model, runtimeMode: 'full-access' }
      const fake = yield* fakeWithProject(repository, {
        threads: [
          { ...base, threadId: 'thr-used', worktreePath: null, itemCount: 2, latestRunId: 'run-old' },
          { ...base, threadId: 'thr-renamed', title: 'Fix the login bug', worktreePath: null },
          { ...base, threadId: 'thr-worktree', worktreePath: repository.worktree },
          { ...base, threadId: 'thr-root', worktreePath: null },
        ],
      })
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.mainSub), sessionNew(3, repository.worktree)], (line) =>
        line.id === 3 ? [prompt(4, String(line.result?.['sessionId']), ['Context: https://linear.example/issue/EX-2\n\nTidy the worktree.'])] : [])
      expect(answer(lines, 2)?.result?.['sessionId']).toBe(sessionIdFor('thr-root'))
      expect(answer(lines, 3)?.result?.['sessionId']).toBe(sessionIdFor('thr-worktree'))
      expect(callsTo(fake, 't3_thread_launch')).toHaveLength(0)
      expect(callsTo(fake, 't3_thread_configure')).toStrictEqual([
        { threadId: 'thr-worktree', modelSelection: { instanceId: 'alpha', model: 'alpha-large', options: [{ id: 'reasoningEffort', value: 'low' }] } },
      ])
      expect(callsTo(fake, 't3_thread_send')[0]).toMatchObject({ threadId: 'thr-worktree', message: 'Context: https://linear.example/issue/EX-2\n\nTidy the worktree.' })
      expect(fake.t3.threads.get('thr-worktree')?.title).toBe('Tidy the worktree.')
      expect(answer(lines, 4)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('applies a changed model once, just before the next message, and joins later inputs with a blank line', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const sessionId = sessionIdFor('thr-synthetic-1')
        if (line.id === 2) return [setOption(3, sessionId, 'model', 'beta/beta-one')]
        if (line.id === 3) return [prompt(4, sessionId, ['First question.'])]
        if (line.id === 4) return [prompt(5, sessionId, ['Second question.', '/skill-only\n\nThird question.'])]
        return []
      })
      expect(optionValues(answer(lines, 3))).toStrictEqual({ model: 'beta/beta-one', effort: 'low' })
      const configured = callsTo(fake, 't3_thread_configure')
      expect(configured).toHaveLength(1)
      expect(configured[0]).toMatchObject({ threadId: 'thr-synthetic-1', modelSelection: { instanceId: 'beta', model: 'beta-one', options: [{ id: 'effort', value: 'low' }] } })
      expect(callsTo(fake, 't3_thread_send').map((call) => call['message'])).toStrictEqual(['First question.', 'Second question.\n\nThird question.'])
      expect(callsTo(fake, 't3_thread_update')).toHaveLength(1)
      expect(answer(lines, 5)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('ends each failed turn with one sentence and end_turn, closing its tool steps first', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const runs: ReadonlyArray<RunScript> = [
        { steps: [{ status: 'running', items: [{ itemId: 'c1', type: 'command_execution', status: 'running', text: '$ make' }] }, { status: 'failed', items: [{ itemId: 'e1', type: 'error', status: 'completed', text: 'The model refused' }] }] },
        { steps: [{ status: 'interrupted' }] },
        { steps: [{ status: 'failed' }] },
        { steps: [{ status: 'running', items: [{ itemId: 'x1', type: 'assistant_message', status: 'running', text: 'Starting' }] }, { status: 'completed', restartAs: 'run-restarted', items: [{ itemId: 'x2', type: 'assistant_message', status: 'completed', text: 'Restarted' }] }] },
        { steps: [{ status: 'waiting', items: [{ itemId: 'q1', type: 'approval_request', status: 'waiting', text: 'Allow npm install?' }] }] },
      ]
      const fake = yield* fakeWithProject(repository, { runs })
      const sessionId = sessionIdFor('thr-synthetic-1')
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        const id = typeof line.id === 'number' ? line.id : 0
        if (id >= 2 && id <= 7) return [prompt(id + 1, sessionId, id === 2 ? ['   '] : ['Message ' + String(id) + '.'])]
        return []
      })
      const sentences = updates(lines)
        .filter((update) => update?.['sessionUpdate'] === 'agent_message_chunk' && String(update['messageId']).startsWith('t3-linear-'))
        .map((update) => (update?.['content'] as { text: string }).text)
      expect(sentences).toStrictEqual([
        'The message was empty, so nothing was sent to T3 Code.',
        'The T3 run was stopped in T3 Code before it finished.',
        'The T3 run failed without giving a reason.',
        'T3 Code is waiting for an approval or an answer in the T3 thread; answer it in T3 Code, then send another message here.',
      ])
      // The failure sentence joins the error message, so the worker posts both rather than only the last.
      expect(updates(lines).filter((update) => update?.['messageId'] === 'e1')).toStrictEqual([
        { sessionUpdate: 'agent_message_chunk', messageId: 'e1', content: { type: 'text', text: 'T3 Code reported an error: The model refused' } },
        { sessionUpdate: 'agent_message_chunk', messageId: 'e1', content: { type: 'text', text: '\n\nThe T3 run failed: The model refused.' } },
      ])
      expect(updates(lines)).toContainEqual({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' })
      expect(updates(lines)).toContainEqual({ sessionUpdate: 'agent_message_chunk', messageId: 'x2', content: { type: 'text', text: 'Restarted' } })
      expect(updates(lines)).toContainEqual({ sessionUpdate: 'tool_call_update', toolCallId: 'q1', status: 'failed' })
      for (const id of [3, 4, 5, 6, 7, 8]) expect(answer(lines, id)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(callsTo(fake, 't3_thread_send')).toHaveLength(5)
    }).pipe(Effect.provide(platform)), 30_000)

  it.scopedLive('ends the turn with a sentence when T3 refuses the send or the model switch', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const sessionId = sessionIdFor('thr-synthetic-1')
      const sending = yield* fakeWithProject(repository, { refuseTools: { t3_thread_send: 'thread_not_sendable' } })
      const refusedSend = yield* converse(sending.config, [initialize(1), sessionNew(2, repository.main)], (line) =>
        line.id === 2 ? [prompt(3, sessionId, ['Go.'])] : [])
      expect(updates(refusedSend).map((update) => (update?.['content'] as { text: string }).text)).toStrictEqual([
        'T3 Code could not run this message. T3 Code refused the tool t3_thread_send: T3 refused the synthetic t3_thread_send call.',
      ])
      expect(answer(refusedSend, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })

      const switching = yield* fakeWithProject(repository, { refuseTools: { t3_thread_configure: 'invalid_request' } })
      const refusedSwitch = yield* converse(switching.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (line.id === 2) return [setOption(3, sessionId, 'effort', 'high')]
        if (line.id === 3) return [prompt(4, sessionId, ['Go.'])]
        return []
      })
      expect(updates(refusedSwitch).map((update) => (update?.['content'] as { text: string }).text)).toStrictEqual([
        'The message was not sent, because T3 Code did not switch the thread to the chosen model. T3 Code refused the tool t3_thread_configure: T3 refused the synthetic t3_thread_configure call.',
      ])
      expect(callsTo(switching, 't3_thread_send')).toHaveLength(0)
      expect(answer(refusedSwitch, 4)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('cancels a running prompt: interrupts only the run, closes its tools and answers cancelled within 3 seconds', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const running: RunScript = { steps: [{ status: 'running', items: [{ itemId: 'c1', type: 'command_execution', status: 'running', text: '$ sleep 600' }] }] }
      const fake = yield* fakeWithProject(repository, { runs: [running], waitMs: 400 })
      const sessionId = sessionIdFor('thr-synthetic-1')
      let cancelledAt = 0
      let answeredAt = 0
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (line.id === 2) return [prompt(3, sessionId, ['Run the long job.'])]
        if (line.params?.update['sessionUpdate'] === 'tool_call') {
          cancelledAt = Date.now()
          return [cancel(sessionId)]
        }
        if (line.id === 3) answeredAt = Date.now()
        return []
      })
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(answeredAt - cancelledAt).toBeLessThan(3000)
      expect(callsTo(fake, 't3_thread_interrupt')).toStrictEqual([{ threadId: 'thr-synthetic-1', runId: 'run-synthetic-1', reason: 'Stopped from Linear.' }])
      const result = lines.findIndex((line) => line.id === 3)
      expect(lines[result - 1]?.params?.update).toStrictEqual({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' })
      expect(lines.slice(result + 1)).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('stops the run of a message still being sent when the cancel arrives, and answers cancelled in time', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { runs: [{ steps: [{ status: 'running' }] }], delays: { t3_thread_send: 1500 } })
      const sessionId = sessionIdFor('thr-synthetic-1')
      let cancelledAt = 0
      let answeredAt = 0
      let sendsAtCancel = -1
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (line.id === 2) {
          later(cancel(sessionId), 500)
          setTimeout(() => {
            cancelledAt = Date.now()
            sendsAtCancel = fake.t3.threads.get('thr-synthetic-1')?.latestRunId === null ? 0 : 1
          }, 500)
          return [prompt(3, sessionId, ['Run the long job.'])]
        }
        if (line.id === 3) answeredAt = Date.now()
        return []
      })
      expect(callsTo(fake, 't3_thread_send')).toHaveLength(1)
      expect(sendsAtCancel).toBe(0)
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(answeredAt - cancelledAt).toBeLessThan(3000)
      expect(callsTo(fake, 't3_thread_interrupt')).toStrictEqual([{ threadId: 'thr-synthetic-1', runId: 'run-synthetic-1', reason: 'Stopped from Linear.' }])
      expect(updates(lines)).toStrictEqual([])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('cancels a prompt whose cancel arrives with it, before its fiber has run, without sending anything', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const sessionId = sessionIdFor('thr-synthetic-1')
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) =>
        line.id === 2 ? [prompt(3, sessionId, ['Go.']), cancel(sessionId)] : line.id === 3 ? [prompt(4, sessionId, ['Go again.'])] : [])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(answer(lines, 4)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(callsTo(fake, 't3_thread_send').map((call) => call['message'])).toStrictEqual(['Go again.'])
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('runs a second prompt for a session only once the first is answered', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const slow: RunScript = { steps: [{ status: 'running' }, { status: 'running' }, { status: 'running' }, { status: 'completed', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'First.' }] }] }
      const fake = yield* fakeWithProject(repository, { runs: [slow], waitMs: 50 })
      const sessionId = sessionIdFor('thr-synthetic-1')
      let sendsAtFirstAnswer = -1
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (line.id === 2) return [prompt(3, sessionId, ['One.']), prompt(4, sessionId, ['Two.'])]
        if (line.id === 3) sendsAtFirstAnswer = callsTo(fake, 't3_thread_send').length
        return []
      })
      expect(sendsAtFirstAnswer).toBe(1)
      expect(callsTo(fake, 't3_thread_send').map((call) => call['message'])).toStrictEqual(['One.', 'Two.'])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(answer(lines, 4)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(lines.findIndex((line) => line.id === 3)).toBeLessThan(lines.findIndex((line) => line.id === 4))
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('ends the turn when the message stays queued behind a run waiting on T3, but not behind one that is working', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const blocked: RunScript = { steps: [{ status: 'queued', threadStatus: 'waiting' }] }
      const working: RunScript = {
        steps: [
          ...Array.from({ length: 12 }, () => ({ status: 'queued', threadStatus: 'running' })),
          { status: 'completed', threadStatus: 'completed', items: [{ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Ran after the other run.' }] },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [blocked, working] })
      const sessionId = sessionIdFor('thr-synthetic-1')
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) =>
        line.id === 2 ? [prompt(3, sessionId, ['Answer me.'])] : line.id === 3 ? [prompt(4, sessionId, ['And me.'])] : [])
      const first = lines.findIndex((line) => line.id === 3)
      expect(updates(lines.slice(0, first)).map((update) => (update?.['content'] as { text: string }).text)).toStrictEqual([
        'The message is queued in T3 Code behind a run that is waiting for an approval or an answer; answer it in T3 Code, and the message runs after it there.',
      ])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(updates(lines.slice(first)).map((update) => (update?.['content'] as { text: string }).text)).toStrictEqual(['Ran after the other run.'])
      expect(answer(lines, 4)?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(callsTo(fake, 't3_thread_interrupt')).toHaveLength(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('applies a model change made while T3 is still switching the thread for the message before', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository, { delays: { t3_thread_configure: 400 } })
      const sessionId = sessionIdFor('thr-synthetic-1')
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line, _lines, later) => {
        if (line.id === 2) return [setOption(3, sessionId, 'model', 'beta/beta-one')]
        if (line.id === 3) {
          later(setOption(5, sessionId, 'effort', 'high'), 150)
          return [prompt(4, sessionId, ['First.'])]
        }
        if (line.id === 4) return [prompt(6, sessionId, ['Second.'])]
        return []
      })
      expect(optionValues(answer(lines, 5))).toStrictEqual({ model: 'beta/beta-one', effort: 'high' })
      expect(callsTo(fake, 't3_thread_configure').map((call) => call['modelSelection'])).toStrictEqual([
        { instanceId: 'beta', model: 'beta-one', options: [{ id: 'effort', value: 'low' }] },
        { instanceId: 'beta', model: 'beta-one', options: [{ id: 'effort', value: 'high' }] },
      ])
      expect(answer(lines, 6)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('closes the open tool steps before answering when the turn fails unexpectedly', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const run: RunScript = {
        steps: [
          { status: 'running', items: [{ itemId: 'c1', type: 'command_execution', status: 'running', text: '$ make' }] },
          { status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Half' }] },
          { status: 'completed' },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [run] })
      const sessionId = sessionIdFor('thr-synthetic-1')
      const queue = yield* Queue.unbounded<Option.Option<string>>()
      const lines: Array<Line> = []
      let thrown = false
      const send = (message: Message) => Queue.unsafeOffer(queue, Option.some(JSON.stringify(message) + '\n'))
      send(initialize(1))
      send(sessionNew(2, repository.main))
      const input = Stream.fromQueue(queue).pipe(Stream.takeWhile(Option.isSome), Stream.map((line) => line.value))
      yield* runAgent(input, (text) => Effect.sync(() => {
        const line = JSON.parse(text) as Line
        if (!thrown && line.params?.update['messageId'] === 'a1') {
          thrown = true
          throw new Error('synthetic write failure')
        }
        lines.push(line)
        if (line.id === 2) send(prompt(3, sessionId, ['Build it.']))
        if (line.id === 3) Queue.unsafeOffer(queue, Option.none())
      })).pipe(Effect.withConfigProvider(fake.config))
      const answered = lines.findIndex((line) => line.id === 3)
      expect(lines[answered]?.result).toStrictEqual({ stopReason: 'end_turn' })
      expect(updates(lines.slice(0, answered)).map((update) => update?.['sessionUpdate'] === 'agent_message_chunk' ? (update['content'] as { text: string }).text : update)).toStrictEqual([
        { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'make', kind: 'execute', status: 'in_progress', rawInput: { command: 'make' } },
        { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' },
        'T3 Code could not run this message, because the agent failed unexpectedly.',
      ])
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('keeps relaying past an open to-do list, reads only what is needed of cut items, and adds a late notice to the reply', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const long = 'A'.repeat(70)
      const run: RunScript = {
        steps: [
          {
            status: 'running',
            items: [
              { itemId: 't1', type: 'todo_list', status: 'running', text: '[in_progress] Reproduce\n[pending] Fix' },
              { itemId: 'c1', type: 'command_execution', status: 'running', text: '$ npm test\n' + 'x'.repeat(100) },
              { itemId: 'a1', type: 'assistant_message', status: 'completed', text: long },
            ],
          },
          { status: 'running', items: [{ itemId: 't1', type: 'todo_list', status: 'running', text: '[completed] Reproduce\n[in_progress] Fix' }, { itemId: 'c1', type: 'command_execution', status: 'running', text: '$ npm test\n' + 'y'.repeat(200) }] },
          { status: 'running', items: [{ itemId: 'c1', type: 'command_execution', status: 'completed', text: '$ npm test\nok' }, { itemId: 'a2', type: 'assistant_message', status: 'completed', text: 'Done.' }] },
          {
            status: 'completed',
            items: [
              { itemId: 't1', type: 'todo_list', status: 'completed', text: '[completed] Reproduce\n[completed] Fix' },
              { itemId: 'n1', type: 'system_notice', status: 'completed', text: 'Stopped by the provider' },
            ],
          },
        ],
      }
      const fake = yield* fakeWithProject(repository, { runs: [run], textCap: 30 })
      const sessionId = sessionIdFor('thr-synthetic-1')
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) =>
        line.id === 2 ? [prompt(3, sessionId, ['Test it.'])] : [])
      const reads = callsTo(fake, 't3_thread_read')
      expect(reads.filter((read) => read['itemId'] === 'c1')).toStrictEqual([])
      expect(reads.filter((read) => read['itemId'] === 'a1').map((read) => read['textOffset'])).toStrictEqual([30, 60])
      expect(Math.max(...reads.map((read) => typeof read['afterPosition'] === 'number' ? read['afterPosition'] : -1))).toBe(4)
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'plan').map((update) => update?.['entries'])).toStrictEqual([
        [{ content: 'Reproduce', status: 'in_progress' }, { content: 'Fix', status: 'pending' }],
        [{ content: 'Reproduce', status: 'completed' }, { content: 'Fix', status: 'in_progress' }],
        [{ content: 'Reproduce', status: 'completed' }, { content: 'Fix', status: 'completed' }],
      ])
      expect(updates(lines).filter((update) => update?.['sessionUpdate'] === 'agent_message_chunk')).toStrictEqual([
        { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: long } },
        { sessionUpdate: 'agent_message_chunk', messageId: 'a2', content: { type: 'text', text: 'Done.' } },
        { sessionUpdate: 'agent_message_chunk', messageId: 'a2', content: { type: 'text', text: '\n\nT3 Code notice: Stopped by the provider' } },
      ])
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'end_turn' })
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('never reuses a placeholder thread another session holds or may just have opened', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const base = { projectId: 'project-demo', title: PLACEHOLDER_TITLE, modelSelection: { instanceId: 'alpha', model: 'alpha-large' }, runtimeMode: 'full-access', worktreePath: null }
      const held = yield* fakeWithProject(repository, { threads: [{ ...base, threadId: 'thr-left' }] })
      const both = yield* converse(held.config, [initialize(1), sessionNew(2, repository.main), sessionNew(3, repository.main)])
      expect(answer(both, 2)?.result?.['sessionId']).toBe(sessionIdFor('thr-left'))
      expect(answer(both, 3)?.result?.['sessionId']).toBe(sessionIdFor('thr-synthetic-1'))

      const young = yield* fakeWithProject(repository, { threads: [{ ...base, threadId: 'thr-young', createdAt: new Date().toISOString() }] })
      const fresh = yield* converse(young.config, [initialize(1), sessionNew(2, repository.main)])
      expect(answer(fresh, 2)?.result?.['sessionId']).toBe(sessionIdFor('thr-synthetic-1'))
      expect(callsTo(young, 't3_thread_launch')).toHaveLength(1)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('resumes a thread on its own model, answers -32002 for a missing thread, and falls back for a model it does not offer', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const base = { projectId: 'project-demo', worktreePath: null, runtimeMode: 'full-access' }
      const fake = yield* fakeWithProject(repository, {
        threads: [
          { ...base, threadId: 'thr-old', title: 'Fix the login bug', itemCount: 3, latestRunId: 'run-old', modelSelection: { instanceId: 'beta', model: 'beta-one', options: [{ id: 'effort', value: 'high' }] } },
          { ...base, threadId: 'thr-odd', title: PLACEHOLDER_TITLE, modelSelection: { instanceId: 'zeta', model: 'unknown-model' } },
        ],
      })
      const old = sessionIdFor('thr-old')
      const lines = yield* converse(fake.config, [
        initialize(1),
        resume(2, old, repository.main),
        resume(3, sessionIdFor('thr-gone'), repository.main),
        resume(4, sessionIdFor('thr-odd'), repository.main),
      ], (line) => line.id === 4 ? [prompt(5, old, ['Instructions are not sent after a resume.\n\n', 'Carry on.']), prompt(6, sessionIdFor('thr-odd'), ['Context: https://linear.example/issue/EX-3\n\nName it.'])] : [])
      expect(answer(lines, 2)?.result?.['sessionId']).toBe(old)
      expect(optionValues(answer(lines, 2))).toStrictEqual({ model: 'beta/beta-one', effort: 'high' })
      expect(answer(lines, 3)?.error).toStrictEqual({ code: -32002, message: 'The T3 thread for this session was not found.' })
      expect(optionValues(answer(lines, 4))).toStrictEqual({ model: 'alpha/alpha-large', effort: 'low' })
      // The two prompts run at once on two sessions, so their sends may arrive in either order.
      const sent = callsTo(fake, 't3_thread_send').map((call) => [call['threadId'], call['message']])
      expect(sent).toHaveLength(2)
      expect(sent).toStrictEqual(expect.arrayContaining([
        ['thr-old', 'Instructions are not sent after a resume.\n\nCarry on.'],
        ['thr-odd', 'Context: https://linear.example/issue/EX-3\n\nName it.'],
      ]))
      expect(callsTo(fake, 't3_thread_update')).toStrictEqual([{ threadId: 'thr-odd', action: 'rename', title: 'Name it.' }])
      expect(updates(lines).filter((update) => update?.['messageId'] === 'thr-old-old-0')).toStrictEqual([])
      expect(fake.issuedTokens).toHaveLength(3)
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('closes a session while its prompt runs: the prompt answers cancelled and the sign-in is revoked before the close answer', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const running: RunScript = { steps: [{ status: 'running', items: [{ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Working' }] }] }
      const fake = yield* fakeWithProject(repository, { runs: [running], waitMs: 200 })
      const sessionId = sessionIdFor('thr-synthetic-1')
      let liveAtClose = -1
      const lines = yield* converse(fake.config, [initialize(1), sessionNew(2, repository.main)], (line) => {
        if (line.id === 2) return [prompt(3, sessionId, ['Work.'])]
        if (line.params?.update['sessionUpdate'] === 'agent_message_chunk') return [close(4, sessionId)]
        if (line.id === 4) liveAtClose = fake.liveTokens.size
        return []
      })
      const prompted = lines.findIndex((line) => line.id === 3)
      const closed = lines.findIndex((line) => line.id === 4)
      expect(lines[prompted]?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(prompted).toBeLessThan(closed)
      expect(lines[closed]?.result).toStrictEqual({})
      expect(liveAtClose).toBe(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('stops a running prompt and revokes at once when standard input ends', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const running: RunScript = { steps: [{ status: 'running', items: [{ itemId: 'c1', type: 'command_execution', status: 'running', text: '$ sleep 600' }] }] }
      // Each wait lasts far longer than the bound, so only an aborted wait lets the revocation start in time.
      const fake = yield* fakeWithProject(repository, { runs: [running], waitMs: 5000 })
      const sessionId = sessionIdFor('thr-synthetic-1')
      const queue = yield* Queue.unbounded<Option.Option<string>>()
      const lines: Array<Line> = []
      let endedAt = 0
      const send = (message: Message) => Queue.unsafeOffer(queue, Option.some(JSON.stringify(message) + '\n'))
      send(initialize(1))
      send(sessionNew(2, repository.main))
      const input = Stream.fromQueue(queue).pipe(Stream.takeWhile(Option.isSome), Stream.map((line) => line.value))
      const agent = yield* Effect.fork(runAgent(input, (text) => Effect.sync(() => {
        const line = JSON.parse(text) as Line
        lines.push(line)
        if (line.id === 2) send(prompt(3, sessionId, ['Run the long job.']))
        if (line.params?.update['sessionUpdate'] === 'tool_call') {
          endedAt = Date.now()
          Queue.unsafeOffer(queue, Option.none())
        }
      })).pipe(Effect.withConfigProvider(fake.config)))
      yield* Fiber.join(agent)
      const finished = Date.now()
      expect(answer(lines, 3)?.result).toStrictEqual({ stopReason: 'cancelled' })
      expect(lines.at(-2)?.params?.update).toStrictEqual({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' })
      const revoked = fake.requests.find((request) => request.path === '/oauth/mcp/revoke')
      expect(revoked).toBeDefined()
      // The worker kills the process about 500 ms after it closes standard input.
      expect((revoked?.at ?? Number.POSITIVE_INFINITY) - endedAt).toBeLessThan(400)
      expect(finished - endedAt).toBeLessThan(1500)
      expect(fake.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 20_000)

  it.scopedLive('drops the instructions and launches in another runtime mode when the environment says so', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const fake = yield* fakeWithProject(repository)
      const sessionId = sessionIdFor('thr-synthetic-1')
      yield* converse(withVariables(fake, { T3_LINEAR_INSTRUCTIONS: 'none', T3_LINEAR_RUNTIME_MODE: 'auto' }), [initialize(1), sessionNew(2, repository.main)], (line) =>
        line.id === 2 ? [prompt(3, sessionId, [INSTRUCTIONS, FIRST_INPUT])] : [])
      expect(callsTo(fake, 't3_thread_launch')[0]).toMatchObject({ runtimeMode: 'auto' })
      expect(callsTo(fake, 't3_thread_send')[0]?.['message']).toBe('Context: https://linear.example/issue/EX-1\n\nPlease fix the login bug.\nIt fails on Mondays.')

      const wrong = yield* fakeWithProject(repository)
      const refused = yield* converse(withVariables(wrong, { T3_LINEAR_RUNTIME_MODE: 'yolo' }), [initialize(1), sessionNew(2, repository.main)])
      expect(refused[1]?.error?.code).toBe(-32603)
      expect(refused[1]?.error?.message).toContain('T3_LINEAR_RUNTIME_MODE')
      expect(wrong.liveTokens.size).toBe(0)
    }).pipe(Effect.provide(platform)), 20_000)
})
