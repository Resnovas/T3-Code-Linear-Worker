/**
 * @file tests/src/t3-binary.spec.ts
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
import { ConfigProvider, Effect } from 'effect'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildInvocation, candidatePaths, childEnvironment, findT3Binary, runT3 } from '../../src/t3-binary.js'
import { makeEmptyHomes, makeFakeT3 } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

const search = { override: '/override/t3', t3Home: '/t3home', home: '/home/someone', pathFolders: ['/usr/bin', '/t3home/bin'] }

describe('candidatePaths', () => {
  it('tries the override, T3 home, ~/.local/bin and PATH in that order, without repeats', () => {
    expect(candidatePaths('linux', search)).toStrictEqual([
      '/override/t3',
      join('/t3home', 'bin', 't3'),
      join('/home/someone', '.local', 'bin', 't3'),
      join('/usr/bin', 't3'),
    ])
  })

  it('looks for the Windows launcher names', () => {
    const paths = candidatePaths('win32', { ...search, override: undefined, pathFolders: [] })
    expect(paths).toStrictEqual([
      join('/t3home', 'bin', 't3.exe'),
      join('/t3home', 'bin', 't3.cmd'),
      join('/t3home', 'bin', 't3.bat'),
      join('/home/someone', '.local', 'bin', 't3.exe'),
      join('/home/someone', '.local', 'bin', 't3.cmd'),
      join('/home/someone', '.local', 'bin', 't3.bat'),
    ])
  })
})

describe('buildInvocation', () => {
  it('runs a Windows .cmd through the command interpreter with quoted arguments', () => {
    expect(buildInvocation('win32', 'C:\\Program Files\\T3\\t3.cmd', ['auth', 'pairing', '5"m'])).toStrictEqual({
      command: '"C:\\Program Files\\T3\\t3.cmd"',
      args: ['"auth"', '"pairing"', '"5m"'],
      shell: true,
    })
    expect(buildInvocation('win32', 'C:\\T3\\T3.BAT', [])).toMatchObject({ shell: true })
  })

  it('runs everything else directly', () => {
    expect(buildInvocation('win32', 'C:\\T3\\t3.exe', ['a b'])).toStrictEqual({ command: 'C:\\T3\\t3.exe', args: ['a b'], shell: false })
    expect(buildInvocation('linux', '/usr/bin/t3.cmd', ['x'])).toStrictEqual({ command: '/usr/bin/t3.cmd', args: ['x'], shell: false })
  })
})

describe('childEnvironment', () => {
  it('leaves out the variables that tie a command to a T3 thread', () => {
    expect(childEnvironment({
      PATH: '/usr/bin',
      T3CODE_THREAD_ID: 'thread',
      T3CODE_THREAD_TOKEN: 'synthetic',
      T3CODE_DESKTOP_HOST_SCOPE: 'scope',
      T3CODE_HOME: '/t3',
      EMPTY: undefined,
    })).toStrictEqual({ PATH: '/usr/bin', T3CODE_HOME: '/t3' })
  })
})

describe('findT3Binary', () => {
  it.scoped('finds the command in T3 home first', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      expect(yield* findT3Binary.pipe(Effect.withConfigProvider(fake.config))).toBe(join(fake.t3Home, 'bin', 't3'))
    }).pipe(Effect.provide(platform)))

  it.scoped('prefers T3_LINEAR_T3_BIN and skips folders', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const custom = join(homes.home, 'tools', 't3')
      mkdirSync(join(homes.home, 'tools', 'folder-not-file'), { recursive: true })
      writeFileSync(custom, '')
      const config = ConfigProvider.fromMap(new Map([
        ['T3CODE_HOME', homes.t3Home],
        ['HOME', homes.home],
        ['T3_LINEAR_T3_BIN', custom],
      ]))
      expect(yield* findT3Binary.pipe(Effect.withConfigProvider(config))).toBe(custom)
      const onPath = ConfigProvider.fromMap(new Map([['T3CODE_HOME', homes.t3Home], ['HOME', homes.home], ['PATH', join(homes.home, 'tools')]]))
      expect(yield* findT3Binary.pipe(Effect.withConfigProvider(onPath))).toBe(custom)
    }).pipe(Effect.provide(platform)))

  it.scoped('names the folders it searched when the command is missing', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const error = yield* Effect.flip(findT3Binary.pipe(Effect.withConfigProvider(homes.config)))
      expect(error._tag).toBe('T3BinaryNotFound')
      expect(error.searched).toStrictEqual([join(homes.t3Home, 'bin'), join(homes.home, '.local', 'bin')])
      expect(error.message).toContain('T3_LINEAR_T3_BIN')
    }).pipe(Effect.provide(platform)))
})

describe('runT3', () => {
  it.scoped('returns what the command prints', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const output = yield* runT3(join(fake.t3Home, 'bin', 't3'), ['auth', 'pairing', 'create', '--json', '--ttl', '5m'])
      expect(JSON.parse(output)).toMatchObject({ credential: 'synthetic-pairing-code' })
    }).pipe(Effect.provide(platform)))

  it.scopedLive('retries once and then reports the exit code', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const counter = join(homes.home, 'runs')
      const script = join(homes.home, 't3')
      writeFileSync(script, `#!/usr/bin/env node\nrequire('node:fs').appendFileSync(${JSON.stringify(counter)}, 'x')\nprocess.exit(3)\n`)
      chmodSync(script, 0o755)
      const error = yield* Effect.flip(runT3(script, []))
      expect(error.message).toBe('The t3 command exited with code 3.')
      expect(readFileSync(counter, 'utf8')).toBe('xx')
    }).pipe(Effect.provide(platform)))

  it.live('reports a command that cannot be started', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(runT3('/synthetic/missing/t3', []))
      expect(error._tag).toBe('T3CommandFailed')
      expect(error.message).toContain('could not be started')
    }).pipe(Effect.provide(platform)))
})
