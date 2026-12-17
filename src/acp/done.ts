/**
 * @file src/acp/done.ts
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

import { FileSystem } from '@effect/platform'
import { Effect, Option, Schema } from 'effect'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { threadAlias } from '../aliases.js'
import { homeDirectory, optionalVariable, stateDirectory } from '../environment.js'
import { linkCall, type T3Link } from '../reconnect.js'
import type { T3Client } from '../t3-client.js'
import { settleThread } from '../threads.js'
import { threadIdFrom } from './prompt.js'

// Settling T3 threads whose Linear session was marked done. Linear's worker
// never tells the agent: `session/close` is its idle timeout, sent five
// minutes after every turn. Marking a session done archives it, and the
// worker's own sweep then retires the session's checkout and logs the reason
// `archived`. That log line and the worker's database, which records each
// session's worktree and the ACP session id this program gave it, are the
// only local record of it, so this sweep reads both. Neither is a public
// interface: when either is missing or changes shape the sweep settles
// nothing and the session carries on as before.

/** The log messages that carry the reason a checkout was retired. */
const RETIREMENT_MESSAGES: ReadonlySet<string> = new Set([
  'retired checkout deleted',
  'keeping assigned checkout with local changes or unpushed commits',
])

const LogLine = Schema.parseJson(Schema.Struct({
  msg: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  worktreeId: Schema.optional(Schema.String),
  slotId: Schema.optional(Schema.String),
}))

const decodeLogLine = Schema.decodeUnknownOption(LogLine)

/**
 * Finds the worktrees of archived sessions in the worker's log. A retired
 * checkout names its worktree; a checkout kept for unpushed work names only
 * its slot, which shares its id with the worktree it was made for.
 *
 * @example
 * ```ts
 * import { archivedWorktrees } from './done.js'
 *
 * archivedWorktrees('{"msg":"retired checkout deleted","reason":"archived","worktreeId":"w1"}') // => Set { 'w1' }
 * ```
 * @param log - The worker's log, one JSON object per line.
 * @returns The worktree ids, unknown ones included.
 */
export function archivedWorktrees(log: string): ReadonlySet<string> {
  const found = new Set<string>()
  for (const text of log.split('\n')) {
    if (!text.includes('"archived"')) continue
    const line = decodeLogLine(text)
    if (Option.isNone(line) || line.value.reason !== 'archived' || !RETIREMENT_MESSAGES.has(line.value.msg ?? '')) continue
    const id = line.value.worktreeId ?? line.value.slotId
    if (id !== undefined) found.add(id)
  }
  return found
}

/**
 * One session the worker recorded: its worktree and the ACP session id it was given.
 *
 * @example
 * ```ts
 * import type { WorkerSession } from './done.js'
 *
 * const session: WorkerSession = { worktreeId: 'w1', conversationId: 'dDE' }
 * ```
 */
export interface WorkerSession {
  /** The worktree the session ran in. */
  readonly worktreeId: string
  /** The ACP session id, this program's base64url thread id, if the session ran through ACP. */
  readonly conversationId: string | undefined
}

/**
 * Picks the ACP session ids to settle: those of archived worktrees not
 * settled before.
 *
 * @example
 * ```ts
 * import { sessionsToSettle } from './done.js'
 *
 * sessionsToSettle([{ worktreeId: 'w1', conversationId: 'dDE' }], new Set(['w1']), new Set()) // => ['dDE']
 * ```
 * @param sessions - The worker's sessions.
 * @param archived - The archived worktrees.
 * @param settled - The session ids settled before.
 * @returns The session ids, each once.
 */
export function sessionsToSettle(sessions: ReadonlyArray<WorkerSession>, archived: ReadonlySet<string>, settled: ReadonlySet<string>): ReadonlyArray<string> {
  const picked = new Set<string>()
  for (const session of sessions) {
    if (session.conversationId !== undefined && archived.has(session.worktreeId) && !settled.has(session.conversationId)) picked.add(session.conversationId)
  }
  return [...picked]
}

const SettledFile = Schema.parseJson(Schema.Struct({ settled: Schema.Array(Schema.String) }))

const decodeSettledFile = Schema.decodeUnknownOption(SettledFile)

/**
 * The path of the file that remembers the sessions already settled.
 *
 * @returns `settled-sessions.json` in the state folder.
 */
const settledPath: Effect.Effect<string> = Effect.map(
  stateDirectory,
  /**
   * Joins the file name.
   *
   * @param folder - The state folder.
   * @returns The file's path.
   */
  (folder) => join(folder, 'settled-sessions.json'),
)

/**
 * Reads the worker's sessions from its database, read only. A missing or
 * unreadable database, or one of another shape, gives none.
 *
 * @param path - The worker's `worker.db` file.
 * @example
 * ```ts
 * import { readWorkerSessions } from './done.js'
 *
 * const sessions = readWorkerSessions('/home/a/.linear/local-coding-worker/database/worker.db')
 * ```
 * @returns Each session's worktree and ACP session id.
 */
export function readWorkerSessions(path: string): Effect.Effect<ReadonlyArray<WorkerSession>> {
  return Effect.acquireUseRelease(
    Effect.try(
      /**
       * Opens the database read only.
       *
       * @returns The open database.
       */
      () => new DatabaseSync(path, { readOnly: true }),
    ),
    /**
     * Reads the sessions from the open database.
     *
     * @param database - The open database.
     * @returns The sessions.
     */
    (database) => Effect.try(
      /**
       * Reads every T3 session with a worktree; the worker's other agents
       * keep ids of their own.
       *
       * @returns The sessions.
       */
      () => database.prepare(
        'SELECT worktree_id AS worktreeId, json_extract(data, \'$.conversation.conversationId\') AS conversationId FROM sessions WHERE worktree_id IS NOT NULL AND json_extract(data, \'$.conversation.target\') = \'t3\'',
      ).all().flatMap(
        /**
         * Keeps a row of the expected shape.
         *
         * @param row - One row.
         * @returns The session, or nothing.
         */
        (row): ReadonlyArray<WorkerSession> => typeof row['worktreeId'] === 'string'
          ? [{ worktreeId: row['worktreeId'], conversationId: typeof row['conversationId'] === 'string' ? row['conversationId'] : undefined }]
          : [],
      ),
    ),
    /**
     * Closes the database, ignoring a failure.
     *
     * @param database - The open database.
     * @returns Nothing.
     */
    (database) => Effect.ignore(Effect.try(
      /**
       * Closes the database.
       *
       * @returns Nothing.
       */
      () => database.close(),
    )),
  ).pipe(Effect.orElseSucceed(
    /**
     * Treats an unreadable database as one without sessions.
     *
     * @returns No sessions.
     */
    (): ReadonlyArray<WorkerSession> => [],
  ))
}

/** Whether the sweep is turned off with `T3_LINEAR_SETTLE_DONE=off`. */
const sweepOff: Effect.Effect<boolean> = Effect.map(
  optionalVariable('T3_LINEAR_SETTLE_DONE'),
  /**
   * Reads the value.
   *
   * @param value - The variable, if set.
   * @returns True when it says off.
   */
  (value) => Option.isSome(value) && value.value.trim().toLowerCase() === 'off',
)

/**
 * Settles the T3 thread of every Linear session marked done since the last
 * sweep. Runs once, when a session opens; each failure is ignored, and a
 * thread that failed to settle is tried again by the next sweep.
 *
 * @example
 * ```ts
 * import type { T3Link } from '../reconnect.js'
 * import { settleDoneSessions } from './done.js'
 *
 * const sweep = (link: T3Link) => settleDoneSessions(link)
 * ```
 * @param link - The link to T3.
 * @returns An effect that completes once every thread found was tried.
 */
export function settleDoneSessions(link: T3Link): Effect.Effect<void, never, T3Client | FileSystem.FileSystem> {
  return Effect.gen(
    /**
     * Reads the log and database, then settles and remembers each thread.
     *
     * @returns Nothing.
     */
    function* () {
      if (yield* sweepOff) return
      const fs = yield* FileSystem.FileSystem
      const home = yield* homeDirectory
      // Linear's worker writes its log to the XDG state folder.
      const stateHome = Option.getOrElse(
        yield* optionalVariable('XDG_STATE_HOME'),
        /**
         * Falls back to the default state folder.
         *
         * @returns `~/.local/state`.
         */
        () => join(home, '.local', 'state'),
      )
      const log = yield* Effect.option(fs.readFileString(join(stateHome, 'linear', 'local-coding-worker.log')))
      if (Option.isNone(log)) return
      const archived = archivedWorktrees(log.value)
      if (archived.size === 0) return
      const sessions = yield* readWorkerSessions(join(home, '.linear', 'local-coding-worker', 'database', 'worker.db'))
      const path = yield* settledPath
      const before = Option.flatMap(yield* Effect.option(fs.readFileString(path)), decodeSettledFile)
      const settled = new Set(Option.isSome(before) ? before.value.settled : [])
      const pending = sessionsToSettle(sessions, archived, settled)
      if (pending.length === 0) return
      for (const sessionId of pending) {
        const alias = yield* threadAlias(sessionId)
        const threadId = Option.isSome(alias) ? Option.some(alias.value) : threadIdFrom(sessionId)
        if (Option.isNone(threadId)) continue
        const done = yield* Effect.either(linkCall(link, settleThread(threadId.value)))
        if (done._tag === 'Right') settled.add(sessionId)
      }
      yield* Effect.ignore(fs.makeDirectory(dirname(path), { recursive: true }))
      yield* Effect.ignore(fs.writeFileString(path, JSON.stringify({ settled: [...settled] })))
    },
  )
}
