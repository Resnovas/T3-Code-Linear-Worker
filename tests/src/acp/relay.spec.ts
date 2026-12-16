/**
 * @file tests/src/acp/relay.spec.ts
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
import {
  advanceCursor,
  closeOpenTools,
  emptyRelay,
  holdsCursor,
  needsWholeText,
  planEntries,
  readAgainById,
  type RelayState,
  relayItem,
  sentence,
  type SessionUpdate,
  stripStatusMarkers,
  threadLink,
} from '../../../src/acp/relay.js'
import type { TimelineItem } from '../../../src/threads.js'

// Synthetic activity items in the shape t3_thread_read gives them.

let position = 0
const item = (fields: Partial<TimelineItem> & Pick<TimelineItem, 'itemId' | 'type' | 'status'>): TimelineItem => {
  position += 1
  return { position, runId: 'run-1', title: null, text: null, ...fields }
}

/** Relays items in turn and collects every update. */
const relayAll = (items: ReadonlyArray<TimelineItem>, start: RelayState = emptyRelay) => {
  let state = start
  const updates: Array<SessionUpdate> = []
  for (const next of items) {
    const step = relayItem(state, next)
    state = step.state
    updates.push(...step.updates)
  }
  return { state, updates }
}

describe('stripStatusMarkers', () => {
  it('removes whole markers and holds back a marker still arriving', () => {
    expect(stripStatusMarkers('Done.<!-- linear:status:waiting --> Yes.<!-- linear:status:quiet -->', true)).toBe('Done. Yes.')
    expect(stripStatusMarkers('Done. <!-- linear:sta', false)).toBe('Done. ')
    expect(stripStatusMarkers('Done. <!-- linear:sta', true)).toBe('Done. <!-- linear:sta')
    expect(stripStatusMarkers('a < b', false)).toBe('a < b')
    expect(stripStatusMarkers('plain', false)).toBe('plain')
  })
})

describe('relayItem', () => {
  it('sends only the new end of a growing message, under the item id', () => {
    const { updates } = relayAll([
      item({ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Hel' }),
      item({ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Hello <!-- li' }),
      item({ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'Hello <!-- li' }),
      item({ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Hello <!-- linear:status:quiet -->' }),
      item({ itemId: 'a2', type: 'assistant_message', status: 'completed' }),
    ])
    expect(updates).toStrictEqual([
      { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'Hel' } },
      { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'lo ' } },
    ])
  })

  it('relays reasoning as one thought, and errors and notices as one sentence each', () => {
    const { state, updates } = relayAll([
      item({ itemId: 'r1', type: 'reasoning', status: 'running', text: 'Hmm' }),
      item({ itemId: 'r1', type: 'reasoning', status: 'completed', text: 'Hmm, yes' }),
      item({ itemId: 'e1', type: 'error', status: 'completed', text: ' The model refused. ' }),
      item({ itemId: 'e1', type: 'error', status: 'completed', text: 'The model refused.' }),
      item({ itemId: 'e2', type: 'error', status: 'completed', text: '' }),
      item({ itemId: 'n1', type: 'system_notice', status: 'completed', text: 'Context was compacted.' }),
      item({ itemId: 'n2', type: 'system_notice', status: 'completed', title: 'MCP server one failed to start', text: 'Long provider error with internal details.' }),
    ])
    expect(updates).toStrictEqual([
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking' } },
      { sessionUpdate: 'agent_message_chunk', messageId: 'e1', content: { type: 'text', text: 'T3 Code reported an error: The model refused.' } },
      { sessionUpdate: 'agent_message_chunk', messageId: 'e1', content: { type: 'text', text: '\n\nT3 Code notice: Context was compacted.' } },
      { sessionUpdate: 'agent_message_chunk', messageId: 'e1', content: { type: 'text', text: '\n\nT3 Code notice: MCP server one failed to start' } },
    ])
    expect(state.errors).toStrictEqual(['The model refused.'])
  })

  it('opens a command once, renames it when the command arrives and closes it when it ends', () => {
    const { updates } = relayAll([
      item({ itemId: 'c1', type: 'command_execution', status: 'running', text: '' }),
      item({ itemId: 'c1', type: 'command_execution', status: 'running', text: '$ npm test\n' }),
      item({ itemId: 'c1', type: 'command_execution', status: 'failed', text: '$ npm test\n1 failed' }),
      item({ itemId: 'c1', type: 'command_execution', status: 'completed', text: '$ npm test\n1 failed' }),
      item({ itemId: 'c2', type: 'command_execution', status: 'running', title: 'Build' }),
    ])
    expect(updates).toStrictEqual([
      { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Command', kind: 'execute', status: 'in_progress' },
      { sessionUpdate: 'tool_call_update', toolCallId: 'c1', title: 'npm test', rawInput: { command: 'npm test' } },
      { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' },
      { sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'Build', kind: 'execute', status: 'in_progress' },
    ])
  })

  it('maps each tool-like item to its kind and title', () => {
    const { updates } = relayAll([
      item({ itemId: 'f1', type: 'file_change', status: 'completed', text: 'src/a.ts\n+1 -1' }),
      item({ itemId: 'f2', type: 'file_change', status: 'running', text: '' }),
      item({ itemId: 'd1', type: 'dynamic_tool', status: 'running', text: '{"toolName":"lookup","input":{"q":"x"}}' }),
      item({ itemId: 'd2', type: 'dynamic_tool', status: 'running', text: '{"toolName":"cut', title: 'Partial tool' }),
      item({ itemId: 'd3', type: 'dynamic_tool', status: 'running', text: '{"input":{}}' }),
      item({ itemId: 'w1', type: 'web_search', status: 'running', text: JSON.stringify({ patterns: ['effect schema'], results: [] }, null, 2) }),
      item({ itemId: 'w2', type: 'web_search', status: 'running', text: '{\n  "results": []\n}' }),
      item({ itemId: 's1', type: 'file_search', status: 'running', text: JSON.stringify({ pattern: '*.ts' }, null, 2) }),
      item({ itemId: 's2', type: 'file_search', status: 'running' }),
      item({ itemId: 'g1', type: 'subagent', status: 'running', title: 'Reviewer' }),
      item({ itemId: 'p1', type: 'approval_request', status: 'waiting' }),
      item({ itemId: 'u1', type: 'user_input_request', status: 'waiting', title: '  ' }),
    ])
    expect(updates.map((update) => [update['toolCallId'], update['kind'], update['title']])).toStrictEqual([
      ['f1', 'edit', 'src/a.ts'],
      ['f1', undefined, undefined],
      ['f2', 'edit', 'File change'],
      ['d1', 'other', 'lookup'],
      ['d2', 'other', 'Partial tool'],
      ['d3', 'other', 'Tool'],
      ['w1', 'fetch', 'effect schema'],
      ['w2', 'fetch', 'Web search'],
      ['s1', 'search', '*.ts'],
      ['s2', 'search', 'File search'],
      ['g1', 'other', 'Reviewer'],
      ['p1', 'other', 'Approval request in T3 Code'],
      ['u1', 'other', 'Question in T3 Code'],
    ])
    expect(updates[0]).toStrictEqual({ sessionUpdate: 'tool_call', toolCallId: 'f1', title: 'src/a.ts', kind: 'edit', status: 'in_progress', locations: [{ path: 'src/a.ts' }] })
    expect(updates[3]).toMatchObject({ rawInput: { q: 'x' } })
    expect(updates[6]).toMatchObject({ rawInput: { query: 'effect schema' } })
    expect(updates[7]).not.toHaveProperty('rawInput')
    expect(updates[8]).toMatchObject({ rawInput: { pattern: '*.ts' } })
  })

  it('names a search or MCP tool step from the start of a cut text, and keeps its title while the text is cut', () => {
    const longResults = JSON.stringify({ patterns: ['what is "effect"'], results: [{ snippet: 'x'.repeat(100) }] }, null, 2).slice(0, 60)
    const { updates } = relayAll([
      item({ itemId: 'w1', type: 'web_search', status: 'running', text: longResults, textTruncated: true }),
      item({ itemId: 'd1', type: 'dynamic_tool', status: 'running', text: '{"toolName":"docs_lookup","input":{"query":"lo', textTruncated: true }),
      item({ itemId: 'd1', type: 'dynamic_tool', status: 'running', text: '{"toolN', textTruncated: true }),
      item({ itemId: 'd1', type: 'dynamic_tool', status: 'completed', text: '{"toolN', textTruncated: true }),
      item({ itemId: 's1', type: 'file_search', status: 'running', text: '{"pattern": "', textTruncated: true }),
    ])
    expect(updates).toStrictEqual([
      { sessionUpdate: 'tool_call', toolCallId: 'w1', title: 'what is "effect"', kind: 'fetch', status: 'in_progress', rawInput: { query: 'what is "effect"' } },
      { sessionUpdate: 'tool_call', toolCallId: 'd1', title: 'docs_lookup', kind: 'other', status: 'in_progress' },
      { sessionUpdate: 'tool_call_update', toolCallId: 'd1', status: 'completed' },
      { sessionUpdate: 'tool_call', toolCallId: 's1', title: 'File search', kind: 'search', status: 'in_progress' },
    ])
  })

  it('adds a sentence to the finished reply, and starts a message of its own after a tool step or a thought', () => {
    const answered = relayAll([item({ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Fixed it.' })])
    expect(sentence(answered.state, 'b1', 'The run stopped.').updates).toStrictEqual([
      { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: '\n\nThe run stopped.' } },
    ])
    const afterTool = relayAll([item({ itemId: 'c1', type: 'command_execution', status: 'running', text: '$ make' })], answered.state)
    const own = sentence(afterTool.state, 'b1', 'The run stopped.')
    expect(own.updates).toStrictEqual([{ sessionUpdate: 'agent_message_chunk', messageId: 'b1', content: { type: 'text', text: 'The run stopped.' } }])
    expect(sentence(own.state, 'b2', 'Again.').updates).toStrictEqual([{ sessionUpdate: 'agent_message_chunk', messageId: 'b1', content: { type: 'text', text: '\n\nAgain.' } }])
    const thought = relayAll([item({ itemId: 'r1', type: 'reasoning', status: 'running' })], answered.state)
    expect(thought.state.reply).toBeUndefined()
    const growing = relayAll([item({ itemId: 'a2', type: 'assistant_message', status: 'running', text: 'Still' })], answered.state)
    expect(growing.state.reply).toBeUndefined()
    const empty = relayAll([item({ itemId: 'a3', type: 'assistant_message', status: 'completed', text: '' })])
    expect(empty.state.reply).toBeUndefined()
    const finishedLater = relayAll([item({ itemId: 'a2', type: 'assistant_message', status: 'completed', text: 'Still' })], growing.state)
    expect(finishedLater).toStrictEqual({ state: { ...finishedLater.state, reply: 'a2' }, updates: [] })
    expect(relayItem(finishedLater.state, item({ itemId: 'a2', type: 'assistant_message', status: 'completed', text: 'Still more' })).updates).toStrictEqual([])
  })

  it('relays a to-do list as a plan only when it changes, and ignores other items', () => {
    const { updates } = relayAll([
      item({ itemId: 't1', type: 'todo_list', status: 'running', text: 'Plan\n[done] One\n[active] Two\n[later] Three' }),
      item({ itemId: 't1', type: 'todo_list', status: 'running', text: 'Plan\n[done] One\n[active] Two\n[later] Three' }),
      item({ itemId: 't2', type: 'todo_list', status: 'running', text: 'No steps here.' }),
      item({ itemId: 'x1', type: 'proposed_plan', status: 'completed', text: '# Plan' }),
      item({ itemId: 'x2', type: 'user_message', status: 'completed', text: 'Hi' }),
      item({ itemId: 'x3', type: 'checkpoint', status: 'completed' }),
    ])
    expect(updates).toStrictEqual([
      { sessionUpdate: 'plan', entries: [{ content: 'One', status: 'completed' }, { content: 'Two', status: 'in_progress' }, { content: 'Three', status: 'pending' }] },
    ])
  })
})

describe('planEntries', () => {
  it('reads at most 100 steps of at most 10000 characters', () => {
    const many = Array.from({ length: 120 }, (_, index) => '[in progress] Step ' + String(index)).join('\n')
    expect(planEntries(many)).toHaveLength(100)
    expect(planEntries('[complete] ' + 'x'.repeat(20_000))[0]?.content).toHaveLength(10_000)
    expect(planEntries('[running] Go\n[Completed] Done')).toStrictEqual([{ content: 'Go', status: 'in_progress' }, { content: 'Done', status: 'completed' }])
  })
})

describe('closeOpenTools', () => {
  it('closes every open step once', () => {
    const { state } = relayAll([
      item({ itemId: 'c1', type: 'command_execution', status: 'running', text: '$ a' }),
      item({ itemId: 'c2', type: 'command_execution', status: 'completed', text: '$ b' }),
    ])
    const closed = closeOpenTools(state, 'failed')
    expect(closed.updates).toStrictEqual([{ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' }])
    expect(closeOpenTools(closed.state, 'completed').updates).toStrictEqual([])
    expect(relayItem(closed.state, item({ itemId: 'c1', type: 'command_execution', status: 'completed', text: '$ a' })).updates).toStrictEqual([])
  })
})

describe('needsWholeText', () => {
  it('reads the rest only of a message not yet sent whole, a to-do list, and an MCP tool step not yet opened', () => {
    const cut = { textTruncated: true, text: 'x' }
    expect(needsWholeText(emptyRelay, item({ itemId: 'a1', type: 'assistant_message', status: 'running', ...cut }))).toBe(true)
    expect(needsWholeText(emptyRelay, item({ itemId: 'a1', type: 'assistant_message', status: 'running', text: 'x' }))).toBe(false)
    expect(needsWholeText(emptyRelay, item({ itemId: 't1', type: 'todo_list', status: 'running', ...cut }))).toBe(true)
    expect(needsWholeText(emptyRelay, item({ itemId: 'c1', type: 'command_execution', status: 'running', ...cut }))).toBe(false)
    expect(needsWholeText(emptyRelay, item({ itemId: 'e1', type: 'error', status: 'completed', ...cut }))).toBe(false)
    const { state } = relayAll([
      item({ itemId: 'a1', type: 'assistant_message', status: 'completed', text: 'Whole.' }),
      item({ itemId: 'd1', type: 'dynamic_tool', status: 'running', text: '{"toolName":"x"}' }),
    ])
    expect(needsWholeText(state, item({ itemId: 'a1', type: 'assistant_message', status: 'completed', ...cut }))).toBe(false)
    expect(needsWholeText(state, item({ itemId: 'd1', type: 'dynamic_tool', status: 'running', ...cut }))).toBe(false)
    expect(needsWholeText(emptyRelay, item({ itemId: 'd1', type: 'dynamic_tool', status: 'running', ...cut }))).toBe(true)
  })
})

describe('advanceCursor', () => {
  const runs = new Set(['run-1'])

  it('moves past finished items and stops before the first unfinished one of a relayed run', () => {
    const items: ReadonlyArray<TimelineItem> = [
      { position: 5, itemId: 'u', runId: 'run-1', type: 'user_message', status: 'running' },
      { position: 6, itemId: 'o', runId: 'run-2', type: 'assistant_message', status: 'running' },
      { position: 7, itemId: 'n', runId: null, type: 'checkpoint', status: 'running' },
      { position: 8, itemId: 'a', runId: 'run-1', type: 'command_execution', status: 'completed' },
      { position: 9, itemId: 'b', runId: 'run-1', type: 'assistant_message', status: 'running' },
      { position: 10, itemId: 'c', runId: 'run-1', type: 'assistant_message', status: 'completed' },
    ]
    expect(advanceCursor(4, items, runs)).toBe(8)
    expect(advanceCursor(4, items.slice(0, 4), runs)).toBe(8)
    expect(advanceCursor(4, [], runs)).toBe(4)
    expect(advanceCursor(12, items.slice(3, 4), runs)).toBe(12)
  })

  it('stops before the message that starts a run nobody knows, when the runs known are given', () => {
    const items: ReadonlyArray<TimelineItem> = [
      { position: 5, itemId: 'a', runId: 'run-1', type: 'assistant_message', status: 'completed' },
      { position: 6, itemId: 'o', runId: 'run-old', type: 'user_message', status: 'completed' },
      { position: 7, itemId: 'u', runId: 'run-new', type: 'user_message', status: 'completed' },
      { position: 8, itemId: 'b', runId: 'run-new', type: 'assistant_message', status: 'completed' },
    ]
    expect(advanceCursor(4, items, runs, new Set(['run-old']))).toBe(6)
    expect(advanceCursor(4, items, runs, new Set(['run-old', 'run-new']))).toBe(8)
    expect(advanceCursor(4, items, new Set(['run-1', 'run-new']), new Set(['run-old']))).toBe(8)
    expect(advanceCursor(4, items, runs)).toBe(8)
  })

  it('moves past a to-do list that is still open, which is read again by its id instead', () => {
    const todo: TimelineItem = { position: 5, itemId: 't', runId: 'run-1', type: 'todo_list', status: 'running' }
    expect(holdsCursor(todo)).toBe(false)
    expect(advanceCursor(4, [todo, { position: 6, itemId: 'a', runId: 'run-1', type: 'command_execution', status: 'completed' }], runs)).toBe(6)
  })
})

describe('long items', () => {
  it('holds the cursor only for a streaming message or thought, and reads other open items again by id', () => {
    const item = (type: string, status: string): TimelineItem => ({ position: 1, itemId: 'i', runId: 'run-1', type, status })
    expect(holdsCursor(item('assistant_message', 'running'))).toBe(true)
    expect(holdsCursor(item('reasoning', 'running'))).toBe(true)
    expect(holdsCursor(item('command_execution', 'running'))).toBe(false)
    expect(holdsCursor(item('assistant_message', 'completed'))).toBe(false)
    expect(readAgainById(item('command_execution', 'running'))).toBe(true)
    expect(readAgainById(item('todo_list', 'running'))).toBe(true)
    expect(readAgainById(item('assistant_message', 'running'))).toBe(false)
    expect(readAgainById(item('user_message', 'running'))).toBe(false)
    expect(readAgainById(item('command_execution', 'completed'))).toBe(false)
  })
})

describe('threadLink', () => {
  it('keeps an https address, takes it out of Markdown, and drops any other', () => {
    expect(threadLink(' https://app.t3.codes/threads/a/b ')).toBe('https://app.t3.codes/threads/a/b')
    expect(threadLink('[Fix it](https://app.t3.codes/threads/a/b)')).toBe('https://app.t3.codes/threads/a/b')
    expect(threadLink('<https://app.t3.codes/threads/a/b>')).toBe('https://app.t3.codes/threads/a/b')
    expect(threadLink('[Fix it](t3-thread://v2/a/b)')).toBeUndefined()
    expect(threadLink('<t3-thread://v2/a/b>')).toBeUndefined()
    expect(threadLink('http://app.t3.codes/threads/a/b')).toBeUndefined()
    expect(threadLink(null)).toBeUndefined()
    expect(threadLink(undefined)).toBeUndefined()
  })
})
