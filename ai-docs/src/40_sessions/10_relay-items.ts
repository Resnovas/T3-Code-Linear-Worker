/**
 * @file ai-docs/src/40_sessions/10_relay-items.ts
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

/**
 * @title Relay activity items as they grow
 *
 * Thread every read through the same `RelayState`: it remembers what was sent
 * for each item, so a message that grew sends only its new end and a tool
 * step opens once. Only a streaming message or thought holds the read
 * position; a long command lets it pass and is read again by its id. Before
 * answering the prompt, close whatever is still open.
 */
import { advanceCursor, closeOpenTools, emptyRelay, readAgainById, relayItem, type SessionUpdate } from '../../../src/acp/relay.js'
import type { TimelineItem } from '../../../src/threads.js'

// Two reads of the same message, as T3 rewrites it, then a command still running.
const reads: ReadonlyArray<TimelineItem> = [
  { position: 1, itemId: 'item-1', runId: 'run-1', type: 'assistant_message', status: 'running', text: 'Looking' },
  { position: 1, itemId: 'item-1', runId: 'run-1', type: 'assistant_message', status: 'completed', text: 'Looking at it now.' },
  { position: 2, itemId: 'item-2', runId: 'run-1', type: 'command_execution', status: 'running', text: '$ npm test\n' },
]

let state = emptyRelay
const updates: Array<SessionUpdate> = []
for (const item of reads) {
  const step = relayItem(state, item)
  state = step.state
  updates.push(...step.updates)
}

// The run ended before the command reported back: close it as failed.
updates.push(...closeOpenTools(state, 'failed').updates)

// 'Looking', ' at it now.', the command opened, then closed.
export const sent: ReadonlyArray<SessionUpdate> = updates

// In the latest read, the message is finished and the command still runs. The command does not
// hold the read position, so the next read starts after it (2), and it is read again by its id
// until it finishes.
const latest = reads.slice(1)
export const nextCursor: number = advanceCursor(0, latest, new Set(['run-1']))
export const watched: ReadonlyArray<string> = latest.filter(readAgainById).map(
  /**
   * Names an item that is read again by its id.
   *
   * @param item - An open item of the run.
   * @returns Its id.
   */
  (item) => item.itemId,
)
