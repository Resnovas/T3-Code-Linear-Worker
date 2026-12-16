/**
 * @file src/aliases.ts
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
import { join } from 'node:path'
import { stateDirectory } from './environment.js'

// The session aliases: when a resumed session's T3 thread was archived or
// moved, the session carries on in a new thread under its old session id,
// because Linear's worker keeps resuming with the id it saved first. This
// file remembers which thread each such session id now names.

/** The alias file's shape: the T3 thread for each session id that moved. */
const AliasFile = Schema.parseJson(Schema.Struct({ aliases: Schema.Record({ key: Schema.String, value: Schema.String }) }))

const decodeAliasFile = Schema.decodeUnknownOption(AliasFile)

/**
 * The path of the alias file in this program's state folder.
 *
 * @returns `session-aliases.json` in the state folder.
 */
const aliasPath: Effect.Effect<string> = Effect.map(
  stateDirectory,
  /**
   * Joins the file name.
   *
   * @param folder - The state folder.
   * @returns The file's path.
   */
  (folder) => join(folder, 'session-aliases.json'),
)

/**
 * Reads every alias. A missing or unreadable file holds none.
 *
 * @returns The aliases by session id.
 */
function readAliases(): Effect.Effect<Readonly<Record<string, string>>, never, FileSystem.FileSystem> {
  return Effect.gen(
    /**
     * Reads and decodes the file.
     *
     * @returns The aliases.
     */
    function* () {
      const fs = yield* FileSystem.FileSystem
      const text = yield* Effect.option(fs.readFileString(yield* aliasPath))
      if (Option.isNone(text)) return {}
      const decoded = decodeAliasFile(text.value)
      return Option.isSome(decoded) ? decoded.value.aliases : {}
    },
  )
}

/**
 * Finds the T3 thread that replaced a session's own thread, if one did.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { threadAlias } from './aliases.js'
 *
 * const alias = threadAlias('c2Vzc2lvbg').pipe(Effect.provide(NodeContext.layer))
 * ```
 * @param sessionId - The session id the worker resumes with.
 * @returns The replacement thread id, or none.
 */
export function threadAlias(sessionId: string): Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem> {
  return Effect.map(
    readAliases(),
    /**
     * Looks the session id up.
     *
     * @param aliases - Every alias.
     * @returns The thread id, or none.
     */
    (aliases) => Object.hasOwn(aliases, sessionId) ? Option.fromNullable(aliases[sessionId]) : Option.none(),
  )
}

/**
 * Records that a session id now names another T3 thread. The file is written
 * whole to a temporary name and then renamed, so a reader never sees half of
 * it. A failure to write is ignored: the session works now, and a later
 * resume finds the old thread changed again and replaces it once more.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { recordAlias } from './aliases.js'
 *
 * const record = recordAlias('c2Vzc2lvbg', 'thr-2').pipe(Effect.provide(NodeContext.layer))
 * ```
 * @param sessionId - The session id the worker resumes with.
 * @param threadId - The thread that now carries the session.
 * @returns An effect that completes once the file is written or the write failed.
 */
export function recordAlias(sessionId: string, threadId: string): Effect.Effect<void, never, FileSystem.FileSystem> {
  return Effect.gen(
    /**
     * Merges the alias into the file.
     *
     * @returns Nothing.
     */
    function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* aliasPath
      const aliases = { ...(yield* readAliases()), [sessionId]: threadId }
      yield* fs.makeDirectory(yield* stateDirectory, { recursive: true })
      const temporary = path + '.' + String(process.pid) + '.tmp'
      yield* fs.writeFileString(temporary, JSON.stringify({ aliases }, null, 2) + '\n')
      yield* fs.rename(temporary, path)
    },
  ).pipe(Effect.ignore)
}
