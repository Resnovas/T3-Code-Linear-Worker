/**
 * @file tests/src/worker-settings.spec.ts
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
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gitFolders, missingCheckouts, readWorkerSettings, usesAbsolutePaths, workerSettingsPath } from '../../src/worker-settings.js'
import { makeEmptyHomes } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

const writeConfig = (home: string, text: string) => {
  const folder = join(home, '.linear', 'local-coding-worker')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'config.json'), text)
}

describe('readWorkerSettings', () => {
  it.scoped('reads the t3 target and known checkouts, and nothing when the file is missing', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const read = readWorkerSettings.pipe(Effect.withConfigProvider(homes.config))
      expect(yield* read).toStrictEqual(Option.none())

      writeConfig(homes.home, JSON.stringify({
        channel: 'synthetic',
        targets: { claude: { enabled: true }, t3: { enabled: true, backend: 'acp', executable: '/usr/bin/node', args: ['/opt/t3-linear-worker/dist/bin.js'] } },
        vcs: { knownCheckouts: ['~/src'] },
      }))
      const settings = Option.getOrThrow(yield* read)
      expect(settings.path).toBe(join(homes.home, '.linear', 'local-coding-worker', 'config.json'))
      expect(yield* workerSettingsPath.pipe(Effect.withConfigProvider(homes.config))).toBe(settings.path)
      expect(settings.t3Target).toStrictEqual({ enabled: true, backend: 'acp', executable: '/usr/bin/node', args: ['/opt/t3-linear-worker/dist/bin.js'] })
      expect(settings.knownCheckouts).toStrictEqual(['~/src'])

      writeConfig(homes.home, JSON.stringify({ targets: { t3: 'odd' } }))
      expect(Option.getOrThrow(yield* read)).toMatchObject({ t3Target: undefined, knownCheckouts: [] })

      writeConfig(homes.home, '{ broken')
      const error = yield* Effect.flip(read)
      expect(error._tag).toBe('SettingsUnreadable')
    }).pipe(Effect.provide(platform)))
})

describe('missingCheckouts', () => {
  it('counts a folder as covered when it, or its parent, is a known checkout', () => {
    const folders = ['/synthetic/src/project-one', '/synthetic/elsewhere/project-two', '/synthetic/home/code/project-three', '/synthetic/exact']
    expect(missingCheckouts(folders, ['/synthetic/src', '~/code', '/synthetic/exact/'], '/synthetic/home')).toStrictEqual(['/synthetic/elsewhere/project-two'])
    expect(missingCheckouts(['/synthetic/home'], ['~'], '/synthetic/home')).toStrictEqual([])
  })

  it('follows Windows path rules: drive letters, either separator after ~, and no regard to case', () => {
    const folders = ['C:\\Users\\Synthetic\\src\\one', 'c:\\users\\synthetic\\CODE\\two', 'D:/work/three', 'C:\\Users\\Synthetic', 'E:\\elsewhere\\four']
    expect(missingCheckouts(folders, ['~\\SRC', '~/code', 'd:\\Work\\', '~'], 'C:\\Users\\synthetic', 'win32')).toStrictEqual(['E:\\elsewhere\\four'])
    expect(missingCheckouts(['/synthetic/Src/one'], ['/synthetic/src'], '/synthetic/home', 'linux')).toStrictEqual(['/synthetic/Src/one'])
    expect(missingCheckouts(['/synthetic/home/x'], ['~\\'], '/synthetic/home', 'linux')).toStrictEqual(['/synthetic/home/x'])
  })

  it('compares without regard to case on macOS, whose file names ignore case by default', () => {
    expect(missingCheckouts(['/Users/Synthetic/Src/one', '/Users/synthetic/other/two'], ['~/src'], '/Users/synthetic', 'darwin')).toStrictEqual(['/Users/synthetic/other/two'])
  })
})

describe('gitFolders', () => {
  it.scoped('counts a folder with a .git folder or file as a checkout, and keeps the order', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const folder = (name: string) => join(homes.home, name)
      mkdirSync(join(folder('checkout'), '.git'), { recursive: true })
      // A linked worktree has a .git file that points at the main checkout.
      mkdirSync(folder('worktree'), { recursive: true })
      writeFileSync(join(folder('worktree'), '.git'), 'gitdir: ' + join(folder('checkout'), '.git', 'worktrees', 'worktree') + '\n')
      mkdirSync(folder('plain'), { recursive: true })
      const folders = [folder('plain'), folder('checkout'), folder('missing'), folder('worktree')]
      expect(yield* gitFolders(folders)).toStrictEqual({
        checkouts: [folder('checkout'), folder('worktree')],
        others: [folder('plain'), folder('missing')],
      })
      expect(yield* gitFolders([])).toStrictEqual({ checkouts: [], others: [] })
    }).pipe(Effect.provide(platform)))
})

describe('usesAbsolutePaths', () => {
  it('needs both the executable and the script to be absolute', () => {
    expect(usesAbsolutePaths({ executable: '/usr/bin/node', args: ['/opt/bin.js'] }, 'linux')).toBe(true)
    expect(usesAbsolutePaths({ executable: 'node', args: ['/opt/bin.js'] }, 'linux')).toBe(false)
    expect(usesAbsolutePaths({ executable: '/usr/bin/node', args: ['dist/bin.js'] }, 'darwin')).toBe(false)
    expect(usesAbsolutePaths({ executable: '/usr/bin/node' }, 'linux')).toBe(false)
    expect(usesAbsolutePaths({})).toBe(false)
  })

  it('needs a drive or server in each path on Windows, as a path without one depends on the current drive', () => {
    expect(usesAbsolutePaths({ executable: 'C:\\Program Files\\nodejs\\node.exe', args: ['d:/worker/dist/bin.js'] }, 'win32')).toBe(true)
    expect(usesAbsolutePaths({ executable: '\\\\server\\share\\node.exe', args: ['//server/share/bin.js'] }, 'win32')).toBe(true)
    expect(usesAbsolutePaths({ executable: '/usr/bin/node', args: ['/opt/bin.js'] }, 'win32')).toBe(false)
    expect(usesAbsolutePaths({ executable: 'C:\\nodejs\\node.exe', args: ['\\worker\\bin.js'] }, 'win32')).toBe(false)
    expect(usesAbsolutePaths({ executable: 'C:node.exe', args: ['C:\\worker\\bin.js'] }, 'win32')).toBe(false)
    expect(usesAbsolutePaths({ executable: 'node.exe', args: ['C:\\worker\\bin.js'] }, 'win32')).toBe(false)
  })
})
