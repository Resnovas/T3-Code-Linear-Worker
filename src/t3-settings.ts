/**
 * @file src/t3-settings.ts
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
import { t3HomeDirectory } from './environment.js'
import { SettingsUnreadable } from './errors.js'

// T3 Code can remove worktrees on its own (storage cleanup). The worker
// creates worktrees for Linear sessions, so doctor warns when any worktree
// rule is on. Only the cleanup fields of <T3 home>/userdata/settings.json are
// decoded; the rest of the file, which includes provider settings, is ignored
// and never printed.

const CleanupRules = Schema.Struct({
  worktreeAfterDays: Schema.optional(Schema.NullOr(Schema.Number)),
  worktreeSettledAfterDays: Schema.optional(Schema.NullOr(Schema.Number)),
  worktreeOnMerge: Schema.optional(Schema.Boolean),
  worktreeOnDelete: Schema.optional(Schema.Boolean),
  worktreeUnchanged: Schema.optional(Schema.Boolean),
})

const ProjectOverride = Schema.Struct({
  worktreeCleanup: Schema.optional(Schema.NullOr(Schema.Struct({ mode: Schema.String, rules: Schema.optional(CleanupRules) }))),
})

const T3Settings = Schema.parseJson(Schema.Struct({
  storageCleanup: Schema.optional(CleanupRules),
  projectSettingsOverrides: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
}))

/**
 * T3's worktree cleanup rules, as stored in its settings file.
 *
 * @example
 * ```ts
 * import type { CleanupRules } from './t3-settings.js'
 *
 * const rules: CleanupRules = { worktreeAfterDays: 14, worktreeOnMerge: true }
 * ```
 */
export type CleanupRules = typeof CleanupRules.Type

/**
 * The cleanup settings `doctor` reports: the global rules and each project's
 * own choice.
 *
 * @example
 * ```ts
 * import type { CleanupSettings } from './t3-settings.js'
 *
 * const settings: CleanupSettings = { path: '/h/.t3/userdata/settings.json', global: undefined, projects: [] }
 * ```
 */
export interface CleanupSettings {
  /** The settings file that was read. */
  readonly path: string
  /** The global rules, or undefined when the file sets none and T3's defaults apply. */
  readonly global: CleanupRules | undefined
  /** Projects that turn cleanup off or set their own rules; projects that inherit are not listed. */
  readonly projects: ReadonlyArray<{ readonly projectId: string; readonly mode: string; readonly rules: CleanupRules | undefined }>
}

/**
 * Reads T3's storage cleanup settings. A missing file gives none.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { readCleanupSettings } from './t3-settings.js'
 *
 * const settings = Effect.runPromise(readCleanupSettings.pipe(Effect.provide(NodeContext.layer)))
 * ```
 */
export const readCleanupSettings: Effect.Effect<Option.Option<CleanupSettings>, SettingsUnreadable, FileSystem.FileSystem> = Effect.gen(
  /**
   * Reads the file and keeps only the cleanup fields.
   *
   * @returns The cleanup settings, or none when the file does not exist.
   */
  function* () {
    const fs = yield* FileSystem.FileSystem
    const path = join(yield* t3HomeDirectory, 'userdata', 'settings.json')
    const text = yield* Effect.option(fs.readFileString(path))
    if (Option.isNone(text)) return Option.none()
    const settings = yield* Schema.decodeUnknown(T3Settings)(text.value).pipe(Effect.orElseFail(
      /**
       * Reports a file of the wrong shape without quoting it.
       *
       * @returns The failure shown to the user.
       */
      () => new SettingsUnreadable({ path, message: path + ' does not hold storage cleanup settings this program understands.' }),
    ))
    const projects: Array<CleanupSettings['projects'][number]> = []
    for (const [projectId, raw] of Object.entries(settings.projectSettingsOverrides ?? {})) {
      const override = Schema.decodeUnknownOption(ProjectOverride)(raw)
      const cleanup = Option.isSome(override) ? override.value.worktreeCleanup : undefined
      if (cleanup !== undefined && cleanup !== null) projects.push({ projectId, mode: cleanup.mode, rules: cleanup.rules })
    }
    return Option.some({ path, global: settings.storageCleanup, projects })
  },
)

/**
 * Describes each worktree rule that is on, in words.
 *
 * @example
 * ```ts
 * import { activeWorktreeRules } from './t3-settings.js'
 *
 * activeWorktreeRules({ worktreeAfterDays: 14, worktreeOnMerge: true, worktreeUnchanged: false })
 * // => ['remove worktrees after 14 days', 'remove worktrees when their branch is merged']
 * ```
 * @param rules - T3's cleanup rules.
 * @returns One phrase per rule that is on; empty when none is.
 */
export function activeWorktreeRules(rules: CleanupRules): ReadonlyArray<string> {
  const active: Array<string> = []
  if (typeof rules.worktreeAfterDays === 'number') active.push('remove worktrees after ' + String(rules.worktreeAfterDays) + ' days')
  if (typeof rules.worktreeSettledAfterDays === 'number') {
    active.push('remove settled worktrees after ' + String(rules.worktreeSettledAfterDays) + ' days')
  }
  if (rules.worktreeOnMerge === true) active.push('remove worktrees when their branch is merged')
  if (rules.worktreeOnDelete === true) active.push('remove worktrees when their thread is deleted')
  if (rules.worktreeUnchanged === true) active.push('remove worktrees with no changes')
  return active
}
