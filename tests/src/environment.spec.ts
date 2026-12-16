/**
 * @file tests/src/environment.spec.ts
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
import { ConfigProvider, Duration, Effect, Option } from 'effect'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  homeDirectory,
  homeDirectoryFor,
  instructionsMode,
  modelsMode,
  reconnectLimit,
  runtimeMode,
  searchPath,
  stateDirectory,
  t3BinaryOverride,
  t3HomeDirectory,
  watchInterval,
} from '../../src/environment.js'

const withVariables = (entries: ReadonlyArray<readonly [string, string]>) => Effect.withConfigProvider(ConfigProvider.fromMap(new Map(entries)))

describe('environment', () => {
  it.effect('finds the home folder from whichever home variable is set, then the system', () =>
    Effect.gen(function* () {
      expect(yield* homeDirectory.pipe(withVariables([['HOME', '/synthetic/home']]))).toBe('/synthetic/home')
      expect(yield* homeDirectory.pipe(withVariables([['USERPROFILE', 'C:\\Users\\synthetic']]))).toBe('C:\\Users\\synthetic')
      expect(yield* homeDirectory.pipe(withVariables([]))).toBe(homedir())
    }))

  it.effect('prefers USERPROFILE on Windows and HOME elsewhere, as Node does', () =>
    Effect.gen(function* () {
      const both = withVariables([['HOME', '/synthetic/home'], ['USERPROFILE', 'C:\\Users\\synthetic']])
      expect(yield* homeDirectoryFor('win32').pipe(both)).toBe('C:\\Users\\synthetic')
      expect(yield* homeDirectoryFor('linux').pipe(both)).toBe('/synthetic/home')
      expect(yield* homeDirectoryFor('darwin').pipe(both)).toBe('/synthetic/home')
      expect(yield* homeDirectoryFor('win32').pipe(withVariables([['HOME', '/synthetic/home']]))).toBe('/synthetic/home')
      expect(yield* homeDirectoryFor('win32').pipe(withVariables([]))).toBe(homedir())
    }))

  it.effect('uses T3CODE_HOME when set and ~/.t3 otherwise', () =>
    Effect.gen(function* () {
      expect(yield* t3HomeDirectory.pipe(withVariables([['T3CODE_HOME', '/synthetic/t3']]))).toBe('/synthetic/t3')
      expect(yield* t3HomeDirectory.pipe(withVariables([['HOME', '/synthetic/home'], ['T3CODE_HOME', '']]))).toBe(join('/synthetic/home', '.t3'))
    }))

  it.effect('reads the binary override and the search path', () =>
    Effect.gen(function* () {
      expect(yield* t3BinaryOverride.pipe(withVariables([['T3_LINEAR_T3_BIN', '/synthetic/t3']]))).toStrictEqual(Option.some('/synthetic/t3'))
      expect(yield* t3BinaryOverride.pipe(withVariables([]))).toStrictEqual(Option.none())
      const separator = process.platform === 'win32' ? ';' : ':'
      expect(yield* searchPath.pipe(withVariables([['PATH', ['/a', '', '/b'].join(separator)]]))).toStrictEqual(['/a', '/b'])
      expect(yield* searchPath.pipe(withVariables([['Path', '/c']]))).toStrictEqual(['/c'])
      expect(yield* searchPath.pipe(withVariables([]))).toStrictEqual([])
    }))

  it.effect('offers favourites unless T3_LINEAR_MODELS is all', () =>
    Effect.gen(function* () {
      expect(yield* modelsMode.pipe(withVariables([]))).toBe('favorites')
      expect(yield* modelsMode.pipe(withVariables([['T3_LINEAR_MODELS', ' ALL ']]))).toBe('all')
      expect(yield* modelsMode.pipe(withVariables([['T3_LINEAR_MODELS', 'everything']]))).toBe('favorites')
    }))

  it.effect('starts threads with full access unless T3_LINEAR_RUNTIME_MODE names another of T3\'s modes', () =>
    Effect.gen(function* () {
      expect(yield* runtimeMode.pipe(withVariables([]))).toBe('full-access')
      expect(yield* runtimeMode.pipe(withVariables([['T3_LINEAR_RUNTIME_MODE', ' Auto-Accept-Edits ']]))).toBe('auto-accept-edits')
      const wrong = yield* Effect.flip(runtimeMode.pipe(withVariables([['T3_LINEAR_RUNTIME_MODE', 'yolo']])))
      expect(wrong.message).toBe('T3_LINEAR_RUNTIME_MODE is yolo, but it must be one of approval-required, auto-accept-edits, auto, full-access.')
    }))

  it.effect('forwards the instructions unless T3_LINEAR_INSTRUCTIONS is none', () =>
    Effect.gen(function* () {
      expect(yield* instructionsMode.pipe(withVariables([]))).toBe('forward')
      expect(yield* instructionsMode.pipe(withVariables([['T3_LINEAR_INSTRUCTIONS', ' NONE ']]))).toBe('none')
      expect(yield* instructionsMode.pipe(withVariables([['T3_LINEAR_INSTRUCTIONS', 'forward']]))).toBe('forward')
    }))
})

describe('reconnect and state settings', () => {
  it.effect('waits 60 seconds for T3 unless a positive number of seconds is set', () =>
    Effect.gen(function* () {
      expect(Duration.toSeconds(yield* reconnectLimit.pipe(withVariables([])))).toBe(60)
      expect(Duration.toSeconds(yield* reconnectLimit.pipe(withVariables([['T3_LINEAR_RECONNECT_SECONDS', ' 2.5 ']])))).toBe(2.5)
      expect(Duration.toSeconds(yield* reconnectLimit.pipe(withVariables([['T3_LINEAR_RECONNECT_SECONDS', '0']])))).toBe(60)
      expect(Duration.toSeconds(yield* reconnectLimit.pipe(withVariables([['T3_LINEAR_RECONNECT_SECONDS', 'soon']])))).toBe(60)
    }))

  it.effect('watches threads every 5 seconds unless another number of seconds is set, and not at all for 0', () =>
    Effect.gen(function* () {
      const seconds = (interval: Option.Option<Duration.Duration>) => Option.map(interval, Duration.toSeconds)
      expect(seconds(yield* watchInterval.pipe(withVariables([])))).toStrictEqual(Option.some(5))
      expect(seconds(yield* watchInterval.pipe(withVariables([['T3_LINEAR_WATCH_SECONDS', ' 0.5 ']])))).toStrictEqual(Option.some(0.5))
      expect(seconds(yield* watchInterval.pipe(withVariables([['T3_LINEAR_WATCH_SECONDS', '0']])))).toStrictEqual(Option.none())
      expect(seconds(yield* watchInterval.pipe(withVariables([['T3_LINEAR_WATCH_SECONDS', '-1']])))).toStrictEqual(Option.some(5))
      expect(seconds(yield* watchInterval.pipe(withVariables([['T3_LINEAR_WATCH_SECONDS', 'often']])))).toStrictEqual(Option.some(5))
      expect(seconds(yield* watchInterval.pipe(withVariables([['T3_LINEAR_WATCH_SECONDS', ' ']])))).toStrictEqual(Option.some(5))
    }))

  it.effect('keeps its state in the configured folder, else in the home folder', () =>
    Effect.gen(function* () {
      expect(yield* stateDirectory.pipe(withVariables([['T3_LINEAR_STATE_HOME', '/synthetic/state']]))).toBe('/synthetic/state')
      expect(yield* stateDirectory.pipe(withVariables([['HOME', '/synthetic/home'], ['USERPROFILE', '/synthetic/home']]))).toBe(join('/synthetic/home', '.t3-linear-worker'))
    }))
})
