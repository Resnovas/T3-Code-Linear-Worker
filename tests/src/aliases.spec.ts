/**
 * @file tests/src/aliases.spec.ts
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

import { NodeContext } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { ConfigProvider, Effect, Option } from 'effect'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordAlias, threadAlias } from '../../src/aliases.js'

// The session aliases file, in a synthetic state folder.

const stateFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), 'linear-state-'))),
  (root) => Effect.sync(() => rmSync(root, { recursive: true, force: true })),
)

const inState = (folder: string) => Effect.withConfigProvider(ConfigProvider.fromMap(new Map([['T3_LINEAR_STATE_HOME', folder]])))

describe('session aliases', () => {
  it.scopedLive('records aliases, keeps the others and reads them back', () =>
    Effect.gen(function* () {
      const root = yield* stateFolder
      const folder = join(root, 'nested')
      expect(yield* threadAlias('s1').pipe(inState(folder))).toStrictEqual(Option.none())
      yield* recordAlias('s1', 'thr-1').pipe(inState(folder))
      yield* recordAlias('s2', 'thr-2').pipe(inState(folder))
      yield* recordAlias('s1', 'thr-3').pipe(inState(folder))
      expect(yield* threadAlias('s1').pipe(inState(folder))).toStrictEqual(Option.some('thr-3'))
      expect(yield* threadAlias('s2').pipe(inState(folder))).toStrictEqual(Option.some('thr-2'))
      expect(yield* threadAlias('toString').pipe(inState(folder))).toStrictEqual(Option.none())
      expect(JSON.parse(readFileSync(join(folder, 'session-aliases.json'), 'utf8'))).toStrictEqual({ aliases: { s1: 'thr-3', s2: 'thr-2' } })
    }).pipe(Effect.provide(NodeContext.layer)))

  it.scopedLive('reads a damaged file as empty and replaces it on the next record', () =>
    Effect.gen(function* () {
      const folder = yield* stateFolder
      writeFileSync(join(folder, 'session-aliases.json'), '{ not json')
      expect(yield* threadAlias('s1').pipe(inState(folder))).toStrictEqual(Option.none())
      yield* recordAlias('s1', 'thr-1').pipe(inState(folder))
      expect(yield* threadAlias('s1').pipe(inState(folder))).toStrictEqual(Option.some('thr-1'))
    }).pipe(Effect.provide(NodeContext.layer)))

  it.scopedLive('gives up quietly when the state folder cannot be made', () =>
    Effect.gen(function* () {
      const root = yield* stateFolder
      const blocker = join(root, 'file')
      writeFileSync(blocker, 'not a folder')
      yield* recordAlias('s1', 'thr-1').pipe(inState(join(blocker, 'state')))
      mkdirSync(join(root, 'empty'))
      expect(yield* threadAlias('s1').pipe(inState(join(blocker, 'state')))).toStrictEqual(Option.none())
    }).pipe(Effect.provide(NodeContext.layer)))
})
