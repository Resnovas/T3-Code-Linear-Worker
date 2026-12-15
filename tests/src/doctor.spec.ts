/**
 * @file tests/src/doctor.spec.ts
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
import { Effect } from 'effect'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { doctorReport } from '../../src/doctor.js'
import { makeEmptyHomes, makeFakeT3 } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

/** The status word at the start of a line and the padding after it. */
const LABEL = /^(OK|INFO|WARNING|FAIL) +/gm

const writeWorkerConfig = (home: string, value: unknown) => {
  const folder = join(home, '.linear', 'local-coding-worker')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'config.json'), typeof value === 'string' ? value : JSON.stringify(value))
}

const writeT3Settings = (t3Home: string, value: unknown) =>
  writeFileSync(join(t3Home, 'userdata', 'settings.json'), typeof value === 'string' ? value : JSON.stringify(value))

describe('doctorReport', () => {
  it.scopedLive('checks everything against a healthy T3, revokes its token and prints none', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      writeWorkerConfig(fake.home, {
        // Full paths on this platform: on Windows they must name a drive.
        targets: { t3: { enabled: true, backend: 'acp', executable: process.execPath, args: [resolve('/opt/t3-linear-worker/dist/bin.js')] } },
        vcs: { knownCheckouts: [fake.projectFolder('src')] },
      })
      writeT3Settings(fake.t3Home, {
        storageCleanup: { worktreeOnMerge: true, worktreeAfterDays: 30 },
        projectSettingsOverrides: {
          'project-one': { worktreeCleanup: { mode: 'off' } },
          'project-two': { worktreeCleanup: { mode: 'custom', rules: { worktreeUnchanged: true } } },
          'project-unlisted': { worktreeCleanup: { mode: 'custom', rules: { worktreeOnDelete: true } } },
          'project-three': { worktreeCleanup: { mode: 'custom', rules: {} } },
        },
      })
      const report = yield* doctorReport.pipe(Effect.withConfigProvider(fake.config))
      const text = report.lines.join('\n').replace(LABEL, '$1 ')

      expect(report.failures).toBe(0)
      expect(text).toContain('OK T3 Code is running (process ' + String(process.pid) + ').')
      expect(text).toContain('OK Its origin ' + fake.origin + ' is a loopback address.')
      expect(text).toContain('OK The t3 command is at ' + fake.binary + '.')
      expect(text).toContain('OK Signed in to T3 Code with a one-time pairing code.')
      expect(text).toContain('OK The sign-in token was revoked; T3 Code now refuses it.')
      expect(text).toContain('OK Linear would be offered 5 model entries (T3_LINEAR_MODELS=favorites):')
      expect(text).toContain('INFO Linear shows one effort list for every model: Low, Medium, High, Extra high, Max, Persistent. It is approximate, because a model can be offered an effort it does not have.')
      expect(text).toContain('INFO The worker reads this list again when its settings change or when it restarts.')
      expect(text).toContain('OK The worker settings have a t3 target.')
      expect(text).toContain('OK The t3 target starts this program by absolute paths.')
      expect(text).toContain('WARNING 1 T3 project folders are not in vcs.knownCheckouts')
      expect(text).toContain('          ' + fake.projectFolder('elsewhere/project-two'))
      expect(text).not.toContain('not Git checkouts')
      expect(text).toContain('WARNING T3 Code may remove worktrees that the worker creates for Linear sessions. Global rules that are on:')
      expect(text).toContain('          remove worktrees after 30 days')
      expect(text).toContain('INFO Project Project One turns worktree cleanup off.')
      expect(text).toContain('WARNING Project Project Two has its own worktree cleanup rules that are on:')
      expect(text).toContain('WARNING Project project-unlisted has its own worktree cleanup rules that are on:')
      expect(text).toContain('Keeping these rules on is your choice.')

      expect(fake.issuedTokens).toHaveLength(1)
      expect(fake.liveTokens.size).toBe(0)
      for (const token of fake.issuedTokens) expect(text).not.toContain(token)
      expect(text).not.toContain('synthetic-pairing-code')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('reports missing settings, relative paths and dropped entries', () =>
    Effect.gen(function* () {
      const longId = 'x'.repeat(300)
      const fake = yield* makeFakeT3({
        capabilities: {
          providers: [{
            providerInstanceId: 'solo',
            displayName: 'Solo',
            models: [{ id: longId, favorite: true }, { id: 'solo-one', favorite: true }],
          }],
        },
      })
      writeWorkerConfig(fake.home, { targets: { t3: { enabled: false, executable: 'node', args: ['dist/bin.js'] } }, vcs: { knownCheckouts: [fake.projectFolder('src'), fake.projectFolder('elsewhere')] } })
      writeT3Settings(fake.t3Home, { storageCleanup: { worktreeOnMerge: false } })
      const report = yield* doctorReport.pipe(Effect.withConfigProvider(fake.config))
      const text = report.lines.join('\n').replace(LABEL, '$1 ')
      expect(report.failures).toBe(1)
      expect(text).toContain('OK The worker settings have a t3 target, which is turned off.')
      expect(text).toContain('FAIL The t3 target must give absolute paths for both the executable and the script.')
      expect(text).toContain('WARNING 1 model entries were left out:')
      expect(text).toContain('value longer than 256 characters')
      expect(text).toContain('OK Every T3 project folder that is a Git checkout is covered by vcs.knownCheckouts.')
      expect(text).toContain('OK T3 Code\'s global storage cleanup leaves worktrees alone.')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('leaves T3 project folders that are not Git checkouts out of the vcs.knownCheckouts check', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ notCheckouts: ['elsewhere/project-two'] })
      writeWorkerConfig(fake.home, { targets: { t3: { enabled: true, backend: 'acp', executable: process.execPath, args: [resolve('/opt/t3-linear-worker/dist/bin.js')] } }, vcs: { knownCheckouts: [fake.projectFolder('src')] } })
      const text = (yield* doctorReport.pipe(Effect.withConfigProvider(fake.config))).lines.join('\n').replace(LABEL, '$1 ')
      expect(text).toContain('INFO 1 T3 project folders are not Git checkouts, so they do not belong in vcs.knownCheckouts.')
      expect(text).toContain('OK Every T3 project folder that is a Git checkout is covered by vcs.knownCheckouts.')
      expect(text).not.toContain(fake.projectFolder('elsewhere/project-two'))
    }).pipe(Effect.provide(platform)))

  it.scopedLive('reports a T3 with no models, no t3 target and no cleanup settings', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ capabilities: { providers: [] } })
      writeWorkerConfig(fake.home, { targets: { claude: { enabled: true } } })
      writeT3Settings(fake.t3Home, { other: true })
      const text = (yield* doctorReport.pipe(Effect.withConfigProvider(fake.config))).lines.join('\n').replace(LABEL, '$1 ')
      expect(text).toContain('WARNING T3 Code offers no models that Linear could use (T3_LINEAR_MODELS=favorites).')
      expect(text).toContain('have no t3 target yet; `t3-linear-worker doctor --print-target` prints one.')
      expect(text).toContain('INFO T3 Code\'s settings do not set storage cleanup')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('fails clearly when T3 Code refuses the sign-in or settings cannot be read', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ refuse: { step: 'register', status: 403 } })
      writeWorkerConfig(fake.home, '{ broken')
      writeT3Settings(fake.t3Home, '{ broken')
      const report = yield* doctorReport.pipe(Effect.withConfigProvider(fake.config))
      const text = report.lines.join('\n').replace(LABEL, '$1 ')
      expect(report.failures).toBe(1)
      expect(text).toContain('FAIL T3 Code refused the sign-in at the register step (status 403).')
      expect(text).toContain('is not JSON of the shape the worker writes.')
      expect(text).toContain('does not hold storage cleanup settings this program understands.')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('fails without T3 Code and still checks what it can', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const report = yield* doctorReport.pipe(Effect.withConfigProvider(homes.config))
      const text = report.lines.join('\n').replace(LABEL, '$1 ')
      expect(report.failures).toBe(2)
      expect(text).toContain('FAIL T3 Code is not running: it has not written')
      expect(text).toContain('FAIL The t3 command was not found')
      expect(text).toContain('WARNING Linear\'s local coding worker has no settings file yet.')
      expect(text).toContain('INFO T3 Code has no settings file, so its default storage cleanup applies.')
    }).pipe(Effect.provide(platform)))
})
