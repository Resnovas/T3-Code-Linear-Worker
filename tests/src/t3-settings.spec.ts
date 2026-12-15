/**
 * @file tests/src/t3-settings.spec.ts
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
import { Effect, Option } from 'effect'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { activeWorktreeRules, readCleanupSettings } from '../../src/t3-settings.js'
import { makeEmptyHomes } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

describe('activeWorktreeRules', () => {
  it('names every worktree rule that is on', () => {
    expect(activeWorktreeRules({
      worktreeAfterDays: 14,
      worktreeSettledAfterDays: 3,
      worktreeOnMerge: true,
      worktreeOnDelete: true,
      worktreeUnchanged: true,
    })).toStrictEqual([
      'remove worktrees after 14 days',
      'remove settled worktrees after 3 days',
      'remove worktrees when their branch is merged',
      'remove worktrees when their thread is deleted',
      'remove worktrees with no changes',
    ])
    expect(activeWorktreeRules({ worktreeAfterDays: null, worktreeOnMerge: false })).toStrictEqual([])
  })
})

describe('readCleanupSettings', () => {
  it.scoped('reads the global rules and the per-project overrides only', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const read = readCleanupSettings.pipe(Effect.withConfigProvider(homes.config))
      expect(yield* read).toStrictEqual(Option.none())

      const path = join(homes.t3Home, 'userdata', 'settings.json')
      writeFileSync(path, JSON.stringify({
        providers: { synthetic: { apiKey: 'synthetic-not-read' } },
        storageCleanup: { worktreeOnMerge: true, logsAfterDays: 7 },
        projectSettingsOverrides: {
          'project-one': { worktreeCleanup: { mode: 'off' } },
          'project-two': { worktreeCleanup: { mode: 'custom', rules: { worktreeUnchanged: true } } },
          'project-three': { worktreeCleanup: null },
          'project-four': { other: true },
          'project-five': 'odd',
        },
      }))
      const settings = Option.getOrThrow(yield* read)
      expect(settings.global).toStrictEqual({ worktreeOnMerge: true })
      expect(settings.projects).toStrictEqual([
        { projectId: 'project-one', mode: 'off', rules: undefined },
        { projectId: 'project-two', mode: 'custom', rules: { worktreeUnchanged: true } },
      ])
      expect(JSON.stringify(settings)).not.toContain('synthetic-not-read')

      writeFileSync(path, '[]')
      expect((yield* Effect.flip(read))._tag).toBe('SettingsUnreadable')
    }).pipe(Effect.provide(platform)))
})
