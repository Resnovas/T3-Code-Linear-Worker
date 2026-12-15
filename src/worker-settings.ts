/**
 * @file src/worker-settings.ts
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
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { homeDirectory } from './environment.js'
import { SettingsUnreadable } from './errors.js'

// Linear's local coding worker keeps its settings in
// ~/.linear/local-coding-worker/config.json. This module only reads that one
// file, and only the fields below: never the credentials folder beside it.

const Target = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  backend: Schema.optional(Schema.String),
  executable: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
})

const WorkerConfig = Schema.parseJson(Schema.Struct({
  targets: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
  vcs: Schema.optional(Schema.Struct({ knownCheckouts: Schema.optional(Schema.Array(Schema.String)) })),
}))

/**
 * The parts of the worker's settings `doctor` checks.
 *
 * @example
 * ```ts
 * import type { WorkerSettings } from './worker-settings.js'
 *
 * const settings: WorkerSettings = { path: '/h/.linear/local-coding-worker/config.json', t3Target: undefined, knownCheckouts: [] }
 * ```
 */
export interface WorkerSettings {
  /** The settings file that was read. */
  readonly path: string
  /** The `t3` target, when the file has one of the expected shape. */
  readonly t3Target: typeof Target.Type | undefined
  /** The folders the worker may create worktrees from, as written in the file. */
  readonly knownCheckouts: ReadonlyArray<string>
}

/**
 * Reads the worker's settings file. A missing file gives none; a file that is
 * not JSON of the expected shape is an error.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { readWorkerSettings } from './worker-settings.js'
 *
 * const settings = Effect.runPromise(readWorkerSettings.pipe(Effect.provide(NodeContext.layer)))
 * ```
 */
export const readWorkerSettings: Effect.Effect<Option.Option<WorkerSettings>, SettingsUnreadable, FileSystem.FileSystem> = Effect.gen(
  /**
   * Reads and decodes the file, then picks out the `t3` target.
   *
   * @returns The settings, or none when the file does not exist.
   */
  function* () {
    const fs = yield* FileSystem.FileSystem
    const path = join(yield* homeDirectory, '.linear', 'local-coding-worker', 'config.json')
    const text = yield* Effect.option(fs.readFileString(path))
    if (Option.isNone(text)) return Option.none()
    const config = yield* Schema.decodeUnknown(WorkerConfig)(text.value).pipe(Effect.orElseFail(
      /**
       * Reports a file of the wrong shape without quoting it.
       *
       * @returns The failure shown to the user.
       */
      () => new SettingsUnreadable({ path, message: path + ' is not JSON of the shape the worker writes.' }),
    ))
    const target = Schema.decodeUnknownOption(Target)(config.targets?.['t3'])
    return Option.some({ path, t3Target: Option.getOrUndefined(target), knownCheckouts: config.vcs?.knownCheckouts ?? [] })
  },
)

/**
 * Expands a leading `~/` the way the worker does, then resolves the path.
 *
 * @param path - A path from the settings file.
 * @param home - The user's home folder.
 * @returns The absolute path.
 */
function expandHome(path: string, home: string): string {
  if (path === '~') return home
  return resolve(path.startsWith('~/') ? join(home, path.slice(2)) : path)
}

/**
 * Lists the T3 project folders the worker cannot create worktrees for: those
 * that are neither a known checkout nor a direct child of a known folder.
 *
 * @example
 * ```ts
 * import { missingCheckouts } from './worker-settings.js'
 *
 * missingCheckouts(['/h/src/a', '/h/other/b'], ['~/src'], '/h') // => ['/h/other/b']
 * ```
 * @param projectFolders - The workspace folder of each T3 project.
 * @param knownCheckouts - The worker's `vcs.knownCheckouts` entries.
 * @param home - The user's home folder, for `~/` entries.
 * @returns The project folders not covered, in their original order.
 */
export function missingCheckouts(projectFolders: ReadonlyArray<string>, knownCheckouts: ReadonlyArray<string>, home: string): ReadonlyArray<string> {
  const known = new Set<string>()
  for (const entry of knownCheckouts) known.add(expandHome(entry, home))
  const missing: Array<string> = []
  for (const folder of projectFolders) {
    const absolute = resolve(folder)
    if (!known.has(absolute) && !known.has(dirname(absolute))) missing.push(folder)
  }
  return missing
}

/**
 * Tells whether the `t3` target starts this program by absolute paths, which
 * the worker needs because it does not start agents through a login shell.
 *
 * @example
 * ```ts
 * import { usesAbsolutePaths } from './worker-settings.js'
 *
 * usesAbsolutePaths({ executable: '/usr/bin/node', args: ['/opt/worker/dist/bin.js'] }) // => true
 * usesAbsolutePaths({ executable: 'node', args: ['dist/bin.js'] }) // => false
 * ```
 * @param target - The `t3` target from the worker's settings.
 * @param target.executable - The program the worker starts.
 * @param target.args - The program's arguments; the first is this program's script.
 * @returns True when the executable and the script are both absolute.
 */
export function usesAbsolutePaths(target: { readonly executable?: string | undefined; readonly args?: ReadonlyArray<string> | undefined }): boolean {
  const script = target.args?.[0]
  return target.executable !== undefined && isAbsolute(target.executable) && script !== undefined && isAbsolute(script)
}
