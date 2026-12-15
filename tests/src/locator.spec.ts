/**
 * @file tests/src/locator.spec.ts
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
import { spawnSync } from 'node:child_process'
import { utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isLoopbackOrigin, isProcessAlive, locateT3, pinnedOrigin, processStartTime } from '../../src/locator.js'
import { makeEmptyHomes } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

/** A process id that has exited: a short child that has finished. */
const exitedPid = (): number => spawnSync(process.execPath, ['-e', '0']).pid ?? 999_999_999

const writeRuntime = (t3Home: string, runtime: unknown) =>
  writeFileSync(join(t3Home, 'userdata', 'server-runtime.json'), typeof runtime === 'string' ? runtime : JSON.stringify(runtime))

describe('isLoopbackOrigin', () => {
  it('accepts only loopback hosts over http or https', () => {
    expect(isLoopbackOrigin('http://127.0.0.1:3773')).toBe(true)
    expect(isLoopbackOrigin('http://[::1]:3773/')).toBe(true)
    expect(isLoopbackOrigin('https://LOCALHOST:3773')).toBe(true)
    expect(isLoopbackOrigin('http://192.168.1.20:3773')).toBe(false)
    expect(isLoopbackOrigin('http://127.0.0.1.example.com')).toBe(false)
    expect(isLoopbackOrigin('ftp://127.0.0.1')).toBe(false)
    expect(isLoopbackOrigin('not a url')).toBe(false)
  })
})

describe('pinnedOrigin', () => {
  it('replaces localhost with 127.0.0.1 and drops a trailing slash', () => {
    expect(pinnedOrigin('http://localhost:3773/')).toBe('http://127.0.0.1:3773')
    expect(pinnedOrigin('https://LocalHost:3773')).toBe('https://127.0.0.1:3773')
    expect(pinnedOrigin('http://127.0.0.1:3773/')).toBe('http://127.0.0.1:3773')
    expect(pinnedOrigin('http://[::1]:3773')).toBe('http://[::1]:3773')
    expect(pinnedOrigin('not a url')).toBe('not a url')
  })
})

describe('processStartTime', () => {
  it('reads the start time after the process name, even one with spaces and brackets', () => {
    const fields = 'S 1 42 42 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 500 0'
    expect(processStartTime('42 (t3 server) ' + fields, 'cpu 1 2 3\nbtime 1000\n')).toBe(1_005_000)
    expect(processStartTime('42 (odd) name) ' + fields, 'btime 1000\n')).toBe(1_005_000)
    expect(processStartTime('42 (short) S 1', 'btime 1000\n')).toBeUndefined()
    expect(processStartTime('42 (t3) ' + fields, 'no boot time')).toBeUndefined()
  })
})

describe('isProcessAlive', () => {
  it.effect('knows this process is alive and an exited one is not', () =>
    Effect.gen(function* () {
      expect(yield* isProcessAlive(process.pid)).toBe(true)
      expect(yield* isProcessAlive(exitedPid())).toBe(false)
      expect(yield* isProcessAlive(0)).toBe(false)
      expect(yield* isProcessAlive(-4)).toBe(false)
      expect(yield* isProcessAlive(1.5)).toBe(false)
    }))

  // Process 1 belongs to root. For any other user the signal probe fails with
  // EPERM, which must count as not alive.
  it.effect.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('treats a process owned by another user as not alive', () =>
    Effect.gen(function* () {
      expect(yield* isProcessAlive(1)).toBe(false)
    }))
})

describe('locateT3', () => {
  it.scoped('trusts a runtime file whose process is alive and whose origin is loopback', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      writeRuntime(homes.t3Home, { version: 1, pid: process.pid, port: 3773, origin: 'http://127.0.0.1:3773/' })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(homes.config))
      expect(server).toStrictEqual({
        pid: process.pid,
        port: 3773,
        origin: 'http://127.0.0.1:3773',
        runtimeFile: join(homes.t3Home, 'userdata', 'server-runtime.json'),
      })
    }).pipe(Effect.provide(platform)))

  it.scoped('fails with typed errors for every untrusted runtime file', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const locate = locateT3.pipe(Effect.withConfigProvider(homes.config), Effect.flip)

      const missing = yield* locate
      expect(missing._tag).toBe('T3NotRunning')
      expect(missing.message).toContain('has not written')

      writeRuntime(homes.t3Home, '{ not json')
      expect((yield* locate).message).toContain('could not be read')

      writeRuntime(homes.t3Home, { pid: exitedPid(), port: 1, origin: 'http://127.0.0.1:1' })
      expect((yield* locate).message).toBe('T3 Code is not running: the process named in its runtime file has exited.')

      writeRuntime(homes.t3Home, { pid: process.pid, port: 1, origin: 'http://10.0.0.5:1' })
      const refused = yield* locate
      expect(refused).toMatchObject({ _tag: 'T3OriginRefused', origin: 'http://10.0.0.5:1' })
    }).pipe(Effect.provide(platform)))

  it.scoped('pins a localhost origin to 127.0.0.1', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      writeRuntime(homes.t3Home, { pid: process.pid, port: 3773, origin: 'http://localhost:3773' })
      const server = yield* locateT3.pipe(Effect.withConfigProvider(homes.config))
      expect(server.origin).toBe('http://127.0.0.1:3773')
    }).pipe(Effect.provide(platform)))

  it.scoped.runIf(process.platform === 'linux')('refuses a runtime file older than the process it names, which reused the id', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      writeRuntime(homes.t3Home, { pid: process.pid, port: 3773, origin: 'http://127.0.0.1:3773' })
      const written = new Date('2001-01-01T00:00:00Z')
      utimesSync(join(homes.t3Home, 'userdata', 'server-runtime.json'), written, written)
      const error = yield* Effect.flip(locateT3.pipe(Effect.withConfigProvider(homes.config)))
      expect(error).toStrictEqual(expect.objectContaining({
        _tag: 'T3NotRunning',
        message: 'T3 Code is not running: the process named in its runtime file started after the file was written, so it is another program.',
      }))
    }).pipe(Effect.provide(platform)))

  it.scoped('uses ~/.t3 when T3CODE_HOME is not set', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      // Sets only the variable this platform reads first, as os.homedir()
      // does: USERPROFILE on Windows, HOME elsewhere. The order itself is
      // tested for every platform in environment.spec.ts.
      const variables = new Map([[process.platform === 'win32' ? 'USERPROFILE' : 'HOME', homes.home]])
      const error = yield* Effect.flip(locateT3.pipe(Effect.withConfigProvider(ConfigProvider.fromMap(variables))))
      expect(error).toStrictEqual(expect.objectContaining({
        _tag: 'T3NotRunning',
        message: 'T3 Code is not running: it has not written ' + join(homes.home, '.t3', 'userdata', 'server-runtime.json') + '.',
      }))
    }).pipe(Effect.provide(platform)))
})
