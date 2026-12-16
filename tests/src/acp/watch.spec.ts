/**
 * @file tests/src/acp/watch.spec.ts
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
import { messageChunk, type SessionUpdate } from '../../../src/acp/relay.js'
import {
  backgroundOf,
  closeRunCall,
  holdQuote,
  holdUpdate,
  isAnswer,
  NO_BACKGROUND,
  NOTHING_HELD,
  openRunCall,
  quoteFor,
  releaseHeld,
  runCallId,
  runCallStatus,
  startsNewRun,
  takesBackground,
  type Held,
} from '../../../src/acp/watch.js'
import type { TimelineItem } from '../../../src/threads.js'

// The pure parts of watching a thread: which message starts a run nobody
// knows, how a message from T3 is quoted, the run's tool call and background
// entry, and the holder that puts quotes in front of the reply. Every value
// is synthetic.

const typed: TimelineItem = { position: 3, itemId: 'u1', runId: 'run-f', type: 'user_message', status: 'completed', text: 'Fix the tests.', messageId: 'm1', createdBy: 'user', creationSource: 'web' }
const sent: TimelineItem = { ...typed, itemId: 'u2', runId: 'run-own', createdBy: 'agent', creationSource: 'mcp' }
const answered: TimelineItem = { ...typed, itemId: 'u3', messageId: 'async-answer:req-1', creationSource: 'server', text: 'SQLite' }

/** Sends updates through the holder, one after another. */
const through = (held: Held, updates: ReadonlyArray<SessionUpdate>) =>
  updates.reduce<{ held: Held; out: Array<SessionUpdate> }>((state, update) => {
    const step = holdUpdate(state.held, update)
    return { held: step.held, out: [...state.out, ...step.updates] }
  }, { held, out: [] })

describe('runs and messages from T3', () => {
  it('tells a message that starts a run nobody knows from one of a known run or another item', () => {
    expect(startsNewRun(typed, new Set())).toBe(true)
    expect(startsNewRun(typed, new Set(['run-f']))).toBe(false)
    expect(startsNewRun({ ...typed, runId: null }, new Set())).toBe(false)
    expect(startsNewRun({ ...typed, type: 'assistant_message' }, new Set())).toBe(false)
  })

  it('knows an answer to a question by its message id', () => {
    expect(isAnswer(answered)).toBe(true)
    expect(isAnswer(typed)).toBe(false)
    expect(isAnswer({ ...typed, messageId: null })).toBe(false)
  })

  it('quotes a message under a heading that says where it came from', () => {
    expect(quoteFor(typed, true)).toBe('Message typed in T3 Code:\n\n> Fix the tests.')
    expect(quoteFor({ ...typed, creationSource: 'mobile' }, true)).toBe('Message typed in T3 Code:\n\n> Fix the tests.')
    expect(quoteFor(sent, true)).toBe('Message sent to the T3 thread:\n\n> Fix the tests.')
    expect(quoteFor({ ...typed, creationSource: null }, true)).toBe('Message sent to the T3 thread:\n\n> Fix the tests.')
    expect(quoteFor(answered, true)).toBe('Answer given in T3 Code:\n\n> SQLite')
  })

  it('quotes every line, keeps blank lines and shortens a long message', () => {
    expect(quoteFor({ ...typed, text: ' One.\r\n\r\nTwo. ' }, true)).toBe('Message typed in T3 Code:\n\n> One.\n>\n> Two.')
    const long = quoteFor({ ...typed, text: 'a'.repeat(1200) }, true)
    expect(long).toBe('Message typed in T3 Code:\n\n> ' + 'a'.repeat(1000) + '...')
  })

  it('quotes in a run of its own only what a person wrote, and never an answer or an empty message', () => {
    expect(quoteFor(typed, false)).toBe('Message typed in T3 Code:\n\n> Fix the tests.')
    expect(quoteFor(sent, false)).toBeUndefined()
    expect(quoteFor(answered, false)).toBeUndefined()
    expect(quoteFor({ ...typed, text: '  ' }, true)).toBeUndefined()
    expect(quoteFor({ ...typed, text: null }, true)).toBeUndefined()
    expect(quoteFor({ ...typed, type: 'assistant_message' }, true)).toBeUndefined()
  })
})

describe('the run tool call and background entry', () => {
  it('names one tool call for each stretch of a run', () => {
    expect(runCallId('run-f', 1)).toBe('t3-run-run-f')
    expect(runCallId('run-f', 2)).toBe('t3-run-run-f-2')
    expect(openRunCall('t3-run-run-f')).toStrictEqual({ sessionUpdate: 'tool_call', toolCallId: 't3-run-run-f', title: 'Running in T3 Code', kind: 'other', status: 'in_progress' })
    expect(closeRunCall('t3-run-run-f', 'cancelled')).toStrictEqual({ sessionUpdate: 'tool_call_update', toolCallId: 't3-run-run-f', status: 'cancelled' })
  })

  it('closes the tool call as the run ended', () => {
    expect(runCallStatus('completed')).toBe('completed')
    expect(runCallStatus('idle')).toBe('completed')
    expect(runCallStatus('failed')).toBe('failed')
    expect(runCallStatus('interrupted')).toBe('cancelled')
    expect(runCallStatus('rolled_back')).toBe('cancelled')
  })

  it('reports the run as background work the worker can stop, and clears it', () => {
    expect(backgroundOf('t3-run-run-f', 'Fix login')).toStrictEqual({
      sessionUpdate: 'state_update',
      background: [{ type: 'tool_call', toolCallId: 't3-run-run-f', title: 'T3 Code run in Fix login', capabilities: { cancel: {} } }],
    })
    expect(NO_BACKGROUND).toStrictEqual({ sessionUpdate: 'state_update', background: [] })
  })

  it('reports background work only to a worker that takes subagents', () => {
    expect(takesBackground({ subagents: {} })).toBe(true)
    expect(takesBackground({ subagents: null })).toBe(false)
    expect(takesBackground({ subagents: true })).toBe(false)
    expect(takesBackground({})).toBe(false)
    expect(takesBackground(undefined)).toBe(false)
  })
})

describe('the holder', () => {
  const quote = 'Message typed in T3 Code:\n\n> Hi'

  it('passes everything through while there is no quote', () => {
    const updates = [messageChunk('a1', 'Hello'), { sessionUpdate: 'tool_call', toolCallId: 'c1' }, messageChunk('a2', 'Done.')]
    const result = through(NOTHING_HELD, updates)
    expect(result.out).toStrictEqual(updates)
    expect(releaseHeld(result.held, 'fresh').updates).toStrictEqual([])
  })

  it('puts the quote in front of the reply that follows it', () => {
    const result = through(holdQuote(NOTHING_HELD, quote), [messageChunk('a1', 'Hel'), messageChunk('a1', 'lo.')])
    expect(result.out).toStrictEqual([])
    expect(releaseHeld(result.held, 'fresh').updates).toStrictEqual([messageChunk('a1', quote + '\n\nHello.')])
  })

  it('sends text a tool call ends as it was and keeps the quote for the reply', () => {
    const tool = { sessionUpdate: 'tool_call', toolCallId: 'c1' }
    const result = through(holdQuote(NOTHING_HELD, quote), [messageChunk('a1', 'Looking.'), tool, messageChunk('a2', 'Done.')])
    expect(result.out).toStrictEqual([messageChunk('a1', 'Looking.'), tool])
    expect(releaseHeld(result.held, 'fresh').updates).toStrictEqual([messageChunk('a2', quote + '\n\nDone.')])
  })

  it('lets a status alone pass without ending the reply', () => {
    const closed = { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' }
    const result = through(holdQuote(NOTHING_HELD, quote), [messageChunk('a1', 'Done.'), closed])
    expect(result.out).toStrictEqual([closed])
    expect(releaseHeld(result.held, 'fresh').updates).toStrictEqual([messageChunk('a1', quote + '\n\nDone.')])
  })

  it('sends a message the next one replaces as it was', () => {
    const result = through(holdQuote(NOTHING_HELD, quote), [messageChunk('a1', 'First.'), messageChunk('a2', 'Second.')])
    expect(result.out).toStrictEqual([messageChunk('a1', 'First.')])
    expect(releaseHeld(result.held, 'fresh').updates).toStrictEqual([messageChunk('a2', quote + '\n\nSecond.')])
  })

  it('puts the quote after a reply that already went out in part', () => {
    const started = through(NOTHING_HELD, [messageChunk('a1', 'Part one.')])
    const result = through(holdQuote(started.held, quote), [messageChunk('a1', ' Part two.')])
    expect(started.out).toStrictEqual([messageChunk('a1', 'Part one.')])
    expect(releaseHeld(result.held, 'fresh').updates).toStrictEqual([messageChunk('a1', ' Part two.\n\n' + quote)])
  })

  it('adds the quote to the last reply, or sends it alone when there is none', () => {
    const replied = through(NOTHING_HELD, [messageChunk('a1', 'Done.')])
    expect(releaseHeld(holdQuote(replied.held, quote), 'fresh').updates).toStrictEqual([messageChunk('a1', '\n\n' + quote)])
    const step = releaseHeld(holdQuote(holdQuote(NOTHING_HELD, quote), 'Second quote'), 'fresh')
    expect(step.updates).toStrictEqual([messageChunk('fresh', quote + '\n\nSecond quote')])
    expect(step.held.last).toBe('fresh')
  })

  it('takes a chunk without text as empty', () => {
    const result = through(holdQuote(NOTHING_HELD, quote), [{ sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'image' } }, { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: null }])
    expect(releaseHeld(result.held, 'fresh').updates).toStrictEqual([messageChunk('a1', quote + '\n\n')])
  })
})
