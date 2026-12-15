/**
 * @file tests/src/cli.spec.ts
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

import { afterEach, describe, expect, it, vi } from '@effect/vitest'
import { Effect } from 'effect'
import { isAbsolute } from 'node:path'
import { cli } from '../../src/cli.js'
import { makeEmptyHomes, makeFakeT3 } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

/** Collects what the command prints through the console. */
const captureConsole = () => {
  const printed: Array<string> = []
  vi.spyOn(console, 'log').mockImplementation((...values: Array<unknown>) => void printed.push(values.map(String).join(' ')))
  return printed
}

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('cli', () => {
  it.live('prints the t3 target with this Node and an absolute script path', () =>
    Effect.gen(function* () {
      const printed = captureConsole()
      yield* cli(['node', 't3-linear-worker', 'doctor', '--print-target'])
      const target = JSON.parse(printed.join('\n')) as { t3: { enabled: boolean; backend: string; executable: string; args: Array<string> } }
      expect(target.t3).toMatchObject({ enabled: true, backend: 'acp', executable: process.execPath })
      expect(target.t3.args).toHaveLength(1)
      expect(isAbsolute(target.t3.args[0] ?? '')).toBe(true)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('runs doctor and leaves the exit code alone when nothing fails', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const printed = captureConsole()
      yield* cli(['node', 't3-linear-worker', 'doctor']).pipe(Effect.withConfigProvider(fake.config))
      expect(printed.some((line) => line.includes('The sign-in token was revoked'))).toBe(true)
      expect(process.exitCode).toBeUndefined()
    }).pipe(Effect.provide(platform)))

  it.scopedLive('sets exit code 1 when a doctor check fails', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const printed = captureConsole()
      yield* cli(['node', 't3-linear-worker', 'doctor']).pipe(Effect.withConfigProvider(homes.config))
      expect(printed.some((line) => line.startsWith('FAIL'))).toBe(true)
      expect(process.exitCode).toBe(1)
    }).pipe(Effect.provide(platform)))
})
