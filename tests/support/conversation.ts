/**
 * @file tests/support/conversation.ts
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

import { expect } from '@effect/vitest'
import { ConfigProvider, Effect, Option, Queue, Stream } from 'effect'
import { runAgent } from '../../src/acp/agent.js'
import { type FakeT3, type FakeT3Options, makeFakeT3 } from './fake-t3.js'
import type { FakeThreadsOptions } from './fake-threads.js'
import type { TempRepository } from './git.js'

// Conversations with the agent as Linear's worker holds them: the messages
// it sends, copied in shape, and a replay that collects every line the agent
// writes. Every value is synthetic.

/** Phrases the Linear worker reads as "signed out" or "session not found"; only the -32002 answer may carry the second. */
const FORBIDDEN = ['unknown session', 'authentication required', 'unauthenticated', 'not logged in']

export interface Line {
  readonly id?: number | string
  readonly method?: string
  readonly params?: { readonly sessionId: string; readonly update: Record<string, unknown> } & Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly code: number; readonly message: string }
}

export type Message = Record<string, unknown>

export const WORKER_CAPABILITIES = { subagents: {}, session: { cursors: {} }, elicitation: { form: {} } }
export const WORKBENCH = [{ type: 'http', name: 'linear_workbench', url: 'http://127.0.0.1:9/mcp', headers: [] }]

export const initialize = (id: number) => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: WORKER_CAPABILITIES } })
export const sessionNew = (id: number, cwd: string) => ({ jsonrpc: '2.0', id, method: 'session/new', params: { cwd, mcpServers: WORKBENCH } })
export const resume = (id: number, sessionId: string, cwd: string) => ({ jsonrpc: '2.0', id, method: 'session/resume', params: { sessionId, cwd, mcpServers: WORKBENCH } })
export const prompt = (id: number, sessionId: string, texts: ReadonlyArray<string>) => ({
  jsonrpc: '2.0',
  id,
  method: 'session/prompt',
  params: { sessionId, prompt: texts.map((text) => ({ type: 'text', text })) },
})
export const cancel = (sessionId: string) => ({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
export const close = (id: number, sessionId: string) => ({ jsonrpc: '2.0', id, method: 'session/close', params: { sessionId } })
export const setOption = (id: number, sessionId: string, configId: string, value: string) => ({ jsonrpc: '2.0', id, method: 'session/set_config_option', params: { sessionId, configId, value } })
/** The worker's request to stop background work a session reported, as Linear's Stop sends it. */
export const toolCancel = (id: number, sessionId: string, toolCallId: string) => ({ jsonrpc: '2.0', id, method: 'tool_call/cancel', params: { sessionId, toolCallId } })

/** Adds environment variables in front of the fake's own. */
export const withVariables = (fake: FakeT3, variables: Readonly<Record<string, string>>) =>
  ConfigProvider.orElse(ConfigProvider.fromMap(new Map(Object.entries(variables))), () => fake.config)

/** How long a conversation stays open. */
export interface ConverseOptions {
  /**
   * Keeps standard input open, after every request is answered, while this
   * holds for the lines so far: the worker stays connected between prompts
   * and sees the updates the agent sends with no prompt in flight.
   */
  readonly openWhile?: (lines: ReadonlyArray<Line>) => boolean
}

/**
 * Replays a conversation into the agent and collects every line it writes:
 * answers and session updates, also those sent with no prompt in flight.
 * `react` sees each line as it is written and returns the next messages, or
 * sends one after a delay with `later`; standard input ends once every
 * request is answered and `openWhile`, if given, no longer holds.
 */
export const converse = (
  config: ConfigProvider.ConfigProvider,
  opening: ReadonlyArray<Message>,
  react: (line: Line, lines: ReadonlyArray<Line>, later: (message: Message, delayMs: number) => void) => ReadonlyArray<Message> = () => [],
  options: ConverseOptions = {},
) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Option.Option<string>>()
    const lines: Array<Line> = []
    let pending = 0
    // Only the worker's own requests wait for an answer; its answers to the
    // agent's requests do not.
    const isRequest = (message: Message) => message['id'] !== undefined && message['method'] !== undefined
    const send = (message: Message) => {
      if (isRequest(message)) pending += 1
      Queue.unsafeOffer(queue, Option.some(JSON.stringify(message) + '\n'))
    }
    const later = (message: Message, delayMs: number) => {
      if (isRequest(message)) pending += 1
      setTimeout(() => {
        if (isRequest(message)) pending -= 1
        send(message)
      }, delayMs)
    }
    for (const message of opening) send(message)
    const input = Stream.fromQueue(queue).pipe(Stream.takeWhile(Option.isSome), Stream.map((line) => line.value))
    yield* runAgent(input, (text) =>
      Effect.sync(() => {
        const line = JSON.parse(text) as Line
        lines.push(line)
        if (line.id !== undefined && line.method === undefined) pending -= 1
        for (const message of react(line, lines, later)) send(message)
        if (pending === 0 && options.openWhile?.(lines) !== true) Queue.unsafeOffer(queue, Option.none())
      })).pipe(Effect.withConfigProvider(config))
    for (const line of lines) {
      for (const phrase of FORBIDDEN) expect(JSON.stringify(line).toLowerCase()).not.toContain(phrase)
      if (line.error !== undefined && line.error.code !== -32002) expect(line.error.message.toLowerCase()).not.toMatch(/session.*not found/)
    }
    return lines
  })

export const answer = (lines: ReadonlyArray<Line>, id: number) => lines.find((line) => line.id === id)
export const updates = (lines: ReadonlyArray<Line>) => lines.filter((line) => line.method === 'session/update').map((line) => line.params?.update)
export const callsTo = (fake: FakeT3, name: string) => fake.t3.calls.filter((call) => call.name === name).map((call) => call.args)
export const optionValues = (line: Line | undefined) =>
  Object.fromEntries(((line?.result?.['configOptions'] ?? []) as ReadonlyArray<{ id: string; currentValue: string }>).map((option) => [option.id, option.currentValue]))
export const opened = (line: Line) => line.id === 2 ? String(line.result?.['sessionId']) : undefined

/** A fake T3 whose project list holds the repository's main checkout, with any other server options. */
export const fakeWithProject = (repository: TempRepository, threads: Omit<FakeThreadsOptions, 'projects'> = {}, server: Omit<FakeT3Options, 'threads'> = {}) =>
  makeFakeT3({
    ...server,
    threads: {
      projects: [
        { id: 'project-archived', title: 'Old demo', workspaceRoot: repository.main, archivedAt: '2030-01-01T00:00:00.000Z' },
        { id: 'project-gone', title: 'Gone', workspaceRoot: repository.main + '-missing' },
        { id: 'project-demo', title: 'Demo', workspaceRoot: repository.main },
      ],
      ...threads,
    },
  })

