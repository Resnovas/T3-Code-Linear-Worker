/**
 * @file tests/src/setup.spec.ts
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

import { FileSystem, Terminal } from '@effect/platform'
import { afterEach, describe, expect, it, vi } from '@effect/vitest'
import { Effect, Layer, Mailbox, Option } from 'effect'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cli } from '../../src/cli.js'
import { runSetup, type SetupOptions, thisProgramTarget } from '../../src/setup.js'
import { makeEmptyHomes, makeFakeT3 } from '../support/fake-t3.js'
import { platform } from '../support/platform.js'

// Every test runs against a fake T3 and a temporary home folder: setup never
// reads or writes the real worker settings or T3.

/** Collects what setup prints through the console. */
const captureConsole = () => {
  const printed: Array<string> = []
  vi.spyOn(console, 'log').mockImplementation((...values: Array<unknown>) => void printed.push(values.map(String).join(' ')))
  return printed
}

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

const settingsFolder = (home: string) => join(home, '.linear', 'local-coding-worker')
const settingsPath = (home: string) => join(settingsFolder(home), 'config.json')

const writeSettings = (home: string, text: string) => {
  mkdirSync(settingsFolder(home), { recursive: true })
  writeFileSync(settingsPath(home), text)
}

const readSettings = (home: string) => readFileSync(settingsPath(home), 'utf8')

/** Backups setup has made beside the settings file. */
const backups = (home: string) => existsSync(settingsFolder(home)) ? readdirSync(settingsFolder(home)).filter((name) => name.startsWith('config.json.bak-')) : []

/** Every file in the settings folder, to show nothing was left behind. */
const folderFiles = (home: string) => readdirSync(settingsFolder(home)).sort()

const options = (overrides: Partial<SetupOptions> = {}): SetupOptions => ({ name: 't3', yes: false, dryRun: false, remove: false, interactive: false, ...overrides })

/**
 * Settings with keys setup must keep exactly as they are. `src` is the one
 * known checkout: given the fake's `src` folder, it covers project one and
 * project three, and leaves project two missing.
 */
const originalSettings = (src: string) => JSON.stringify({
  channel: 'beta',
  targets: { claude: { enabled: false, args: ['--synthetic'] } },
  vcs: { provider: 'git', knownCheckouts: [src] },
  repositories: { 'owner/name': { worktrees: { spareCount: 2 } } },
  telemetry: false,
}, null, 4)

/**
 * A terminal a test answers. Each time setup asks, it takes the next answer,
 * after running `onAsk`; `undefined` closes the input, as Ctrl+C does.
 */
const answering = (answers: Array<string | undefined>, onAsk: (asked: number) => void = () => undefined) => {
  let asked = 0
  const terminal = Terminal.Terminal.of({
    columns: Effect.succeed(80),
    rows: Effect.succeed(24),
    isTTY: Effect.succeed(true),
    readInput: Effect.gen(function* () {
      asked += 1
      onAsk(asked)
      const mailbox = yield* Mailbox.make<Terminal.UserInput>()
      const answer = answers.shift()
      if (answer === undefined) yield* mailbox.end
      else yield* mailbox.offer({ input: answer === 'enter' ? Option.none() : Option.some(answer), key: { name: answer, ctrl: false, meta: false, shift: false } })
      return mailbox
    }),
    readLine: Effect.succeed(''),
    display: () => Effect.void,
  })
  return { layer: Layer.succeed(Terminal.Terminal, terminal), asked: () => asked }
}

/**
 * A file system that runs `onTemporary` each time setup writes its temporary
 * file, which is after setup read the settings and just before it replaces them.
 */
const changingUnderneath = (onTemporary: (written: number) => void) => {
  let written = 0
  return Layer.effect(FileSystem.FileSystem, Effect.map(FileSystem.FileSystem, (fs) => FileSystem.FileSystem.of({
    ...fs,
    writeFileString: (path, data, writeOptions) => {
      if (path.endsWith('.tmp')) {
        written += 1
        onTemporary(written)
      }
      return fs.writeFileString(path, data, writeOptions)
    },
  })))
}

describe('setup', () => {
  it.scopedLive('prints the plan on a dry run and changes nothing', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      writeFileSync(join(fake.t3Home, 'userdata', 'settings.json'), JSON.stringify({ storageCleanup: { worktreeOnMerge: true } }))
      const printed = captureConsole()
      const code = yield* runSetup(options({ dryRun: true })).pipe(Effect.withConfigProvider(fake.config))
      const text = printed.join('\n')
      expect(code).toBe(0)
      expect(readSettings(fake.home)).toBe(before)
      expect(folderFiles(fake.home)).toStrictEqual(['config.json'])
      expect(readFileSync(join(fake.t3Home, 'userdata', 'settings.json'), 'utf8')).toBe(JSON.stringify({ storageCleanup: { worktreeOnMerge: true } }))
      expect(text).toContain('OK      T3 Code is running (process ' + String(process.pid) + ').')
      expect(text).toContain('OK      The sign-in token was revoked; T3 Code now refuses it.')
      expect(text).toContain('OK      Linear would be offered 5 model entries (T3_LINEAR_MODELS=favorites).')
      expect(text).toContain('WARNING T3 Code may remove worktrees that the worker creates for Linear sessions. Global rules that are on:')
      expect(text).toContain('Keeping these rules on is your choice.')
      expect(text).toContain('INFO    Setup never changes T3 Code\'s settings.')
      expect(text).toContain('Setup will change ' + settingsPath(fake.home) + ':')
      expect(text).toContain('  Add the target t3 to targets:')
      expect(text).toContain('    ' + fake.projectFolder('elsewhere/project-two'))
      expect(text).toContain('This was a dry run, so nothing was changed.')
      expect(fake.liveTokens.size).toBe(0)
      for (const token of fake.issuedTokens) expect(text).not.toContain(token)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('writes the target and the missing folders with --yes, after a backup, and keeps everything else', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      if (process.platform !== 'win32') chmodSync(settingsPath(fake.home), 0o640)
      const printed = captureConsole()
      const code = yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(fake.config))
      const entry = yield* thisProgramTarget
      const written = readSettings(fake.home)
      expect(code).toBe(0)
      expect(written).toBe(JSON.stringify({
        channel: 'beta',
        targets: { claude: { enabled: false, args: ['--synthetic'] }, t3: entry },
        vcs: { provider: 'git', knownCheckouts: [fake.projectFolder('src'), fake.projectFolder('elsewhere/project-two')] },
        repositories: { 'owner/name': { worktrees: { spareCount: 2 } } },
        telemetry: false,
      }, null, 2) + '\n')
      const [backup] = backups(fake.home)
      expect(backup).toMatch(/^config\.json\.bak-\d{8}T\d{6}\.\d{3}Z$/)
      expect(readFileSync(join(settingsFolder(fake.home), backup ?? ''), 'utf8')).toBe(before)
      expect(folderFiles(fake.home)).toStrictEqual([backup, 'config.json'].sort())
      if (process.platform !== 'win32') expect(statSync(settingsPath(fake.home)).mode & 0o777).toBe(0o640)
      const text = printed.join('\n')
      expect(text).toContain('OK      Changed ' + settingsPath(fake.home) + ':\n          added the target t3\n          added 1 folders to vcs.knownCheckouts')
      expect(text).toContain('INFO    The old file is saved as ' + join(settingsFolder(fake.home), backup ?? '') + '.')
      expect(text).toContain('pick the t3 agent')
      expect(text).toContain('  2. Run `t3-linear-worker doctor` to check the setup.')
      expect(text).toContain('To undo, copy ' + join(settingsFolder(fake.home), backup ?? '') + ' over ' + settingsPath(fake.home) + '.')

      const again = captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(fake.config))).toBe(0)
      expect(again.join('\n')).toContain('The worker settings are already set up: the target t3 matches and every T3 project folder is in vcs.knownCheckouts. Nothing to change.')
      expect(readSettings(fake.home)).toBe(written)
      expect(backups(fake.home)).toStrictEqual([backup])
    }).pipe(Effect.provide(platform)))

  it.scopedLive('creates a missing settings file with only the new keys and no backup', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const printed = captureConsole()
      const code = yield* runSetup(options({ yes: true, name: 't3-code' })).pipe(Effect.withConfigProvider(fake.config))
      const entry = yield* thisProgramTarget
      expect(code).toBe(0)
      const folders = ['src/project-one', 'elsewhere/project-two', 'src/project-three'].map(fake.projectFolder)
      expect(JSON.parse(readSettings(fake.home))).toStrictEqual({ targets: { 't3-code': entry }, vcs: { knownCheckouts: folders } })
      expect(folderFiles(fake.home)).toStrictEqual(['config.json'])
      if (process.platform !== 'win32') expect(statSync(settingsPath(fake.home)).mode & 0o777).toBe(0o600)
      const text = printed.join('\n')
      expect(text).toContain('Setup will create ' + settingsPath(fake.home) + ' with only these settings:')
      expect(text).toContain('There was no file before, so there is no backup.')
      expect(text).toContain('To undo, delete ' + settingsPath(fake.home) + '.')
      expect(text).toContain('Run `t3-linear-worker doctor` to check T3 Code. It checks only a target named t3, so it does not check t3-code.')
      expect(text).not.toContain('to check the setup')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('leaves T3 project folders that are not Git checkouts out of vcs.knownCheckouts, and says so', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ notCheckouts: ['elsewhere/project-two'] })
      const printed = captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(fake.config))).toBe(0)
      expect(JSON.parse(readSettings(fake.home)).vcs.knownCheckouts).toStrictEqual([fake.projectFolder('src/project-one'), fake.projectFolder('src/project-three')])
      const text = printed.join('\n')
      expect(text).toContain('INFO    These T3 project folders are not Git checkouts, so setup leaves them out of vcs.knownCheckouts:\n          ' + fake.projectFolder('elsewhere/project-two'))
      expect(text).toContain('          added 2 folders to vcs.knownCheckouts')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('replaces an existing target, keeping its env, after a yes on the terminal', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      writeSettings(fake.home, JSON.stringify({ targets: { t3: { enabled: true, extends: 'claude', env: { T3_LINEAR_MODELS: 'all' } } }, vcs: { knownCheckouts: [fake.projectFolder('src'), fake.projectFolder('elsewhere')] } }))
      const terminal = answering(['y'])
      const printed = captureConsole()
      const code = yield* runSetup(options({ interactive: true })).pipe(Effect.provide(terminal.layer), Effect.withConfigProvider(fake.config))
      const entry = yield* thisProgramTarget
      expect(code).toBe(0)
      expect(terminal.asked()).toBe(1)
      expect(JSON.parse(readSettings(fake.home)).targets.t3).toStrictEqual({ ...entry, env: { T3_LINEAR_MODELS: 'all' } })
      const text = printed.join('\n')
      expect(text).toContain('  Replace the target t3. What changes:')
      expect(text).toContain('    extends: "claude" is removed')
      expect(text).toContain('Every T3 project folder is already in vcs.knownCheckouts.')
      expect(text).toContain('          replaced the target t3')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('changes nothing when the answer is no, Enter or Ctrl+C', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      for (const answer of ['n', 'enter', undefined]) {
        const printed = captureConsole()
        const code = yield* runSetup(options({ interactive: true })).pipe(Effect.provide(answering([answer]).layer), Effect.withConfigProvider(fake.config))
        expect(code).toBe(1)
        expect(printed.join('\n')).toContain('INFO    Nothing was changed.')
      }
      expect(readSettings(fake.home)).toBe(before)
      expect(backups(fake.home)).toStrictEqual([])
    }).pipe(Effect.provide(platform)))

  it.scopedLive('starts over once when the file changes while it waits, and keeps the new contents', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      const changed = JSON.stringify({ channel: 'alpha', vcs: { knownCheckouts: [fake.projectFolder('elsewhere')] } })
      const terminal = answering(['y', 'y'], (asked) => {
        if (asked === 1) writeSettings(fake.home, changed)
      })
      const printed = captureConsole()
      const code = yield* runSetup(options({ interactive: true })).pipe(Effect.provide(terminal.layer), Effect.withConfigProvider(fake.config))
      expect(code).toBe(0)
      expect(terminal.asked()).toBe(2)
      expect(printed.join('\n')).toContain(settingsPath(fake.home) + ' changed while setup was waiting, so setup starts over with its new contents.')
      const written = JSON.parse(readSettings(fake.home))
      expect(written.channel).toBe('alpha')
      expect(written.vcs.knownCheckouts).toStrictEqual([fake.projectFolder('elsewhere'), fake.projectFolder('src/project-one'), fake.projectFolder('src/project-three')])
      const [backup] = backups(fake.home)
      expect(readFileSync(join(settingsFolder(fake.home), backup ?? ''), 'utf8')).toBe(changed)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('gives up when the file changes again', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      const terminal = answering(['y', 'y'], (asked) => writeSettings(fake.home, JSON.stringify({ channel: 'round-' + String(asked) })))
      const printed = captureConsole()
      const code = yield* runSetup(options({ interactive: true })).pipe(Effect.provide(terminal.layer), Effect.withConfigProvider(fake.config))
      expect(code).toBe(1)
      expect(printed.join('\n')).toContain('FAIL    ' + settingsPath(fake.home) + ' changed again while setup was waiting, so setup gave up.')
      expect(readSettings(fake.home)).toBe(JSON.stringify({ channel: 'round-2' }))
      expect(backups(fake.home)).toStrictEqual([])
    }).pipe(Effect.provide(platform)))

  it.scopedLive('starts over when the file changes after it was read again, and backs up what the plan was made from', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      const changed = JSON.stringify({ channel: 'alpha', repositories: { 'owner/name': { worktrees: { spareCount: 5 } } } })
      const printed = captureConsole()
      const code = yield* runSetup(options({ yes: true })).pipe(
        Effect.provide(changingUnderneath((written) => {
          if (written === 1) writeSettings(fake.home, changed)
        })),
        Effect.withConfigProvider(fake.config),
      )
      expect(code).toBe(0)
      expect(printed.join('\n')).toContain(settingsPath(fake.home) + ' changed while setup was waiting, so setup starts over with its new contents.')
      const written = JSON.parse(readSettings(fake.home))
      expect(written.channel).toBe('alpha')
      expect(written.repositories).toStrictEqual({ 'owner/name': { worktrees: { spareCount: 5 } } })
      const [backup] = backups(fake.home)
      expect(readFileSync(join(settingsFolder(fake.home), backup ?? ''), 'utf8')).toBe(changed)
      expect(folderFiles(fake.home)).toStrictEqual([backup, 'config.json'].sort())
    }).pipe(Effect.provide(platform)))

  it.scopedLive('gives up, leaving no backup or temporary file, when the file keeps changing just before the write', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      const printed = captureConsole()
      const code = yield* runSetup(options({ yes: true })).pipe(
        Effect.provide(changingUnderneath((written) => writeSettings(fake.home, JSON.stringify({ channel: 'round-' + String(written) })))),
        Effect.withConfigProvider(fake.config),
      )
      expect(code).toBe(1)
      expect(printed.join('\n')).toContain('FAIL    ' + settingsPath(fake.home) + ' changed again while setup was waiting, so setup gave up.')
      expect(readSettings(fake.home)).toBe(JSON.stringify({ channel: 'round-2' }))
      expect(folderFiles(fake.home)).toStrictEqual(['config.json'])
    }).pipe(Effect.provide(platform)))

  it.scopedLive('writes through a settings file that is a link, and keeps the link', () =>
    Effect.gen(function* () {
      // Making a link needs extra rights on Windows, so this runs on Linux and macOS.
      if (process.platform === 'win32') return
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      const dotfiles = join(fake.home, 'dotfiles')
      mkdirSync(dotfiles, { recursive: true })
      writeFileSync(join(dotfiles, 'config.json'), before)
      mkdirSync(settingsFolder(fake.home), { recursive: true })
      symlinkSync(join(dotfiles, 'config.json'), settingsPath(fake.home))
      captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(fake.config))).toBe(0)
      expect(lstatSync(settingsPath(fake.home)).isSymbolicLink()).toBe(true)
      expect(JSON.parse(readFileSync(join(dotfiles, 'config.json'), 'utf8')).targets.t3).toStrictEqual(yield* thisProgramTarget)
      expect(readdirSync(dotfiles)).toStrictEqual(['config.json'])
      const [backup] = backups(fake.home)
      expect(readFileSync(join(settingsFolder(fake.home), backup ?? ''), 'utf8')).toBe(before)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('warns in the plan when writing the file back changes more than its spacing', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      const original = '{"targets":{"claude":{"enabled":true},"2":{"enabled":false}}}'
      writeSettings(fake.home, original)
      const printed = captureConsole()
      expect(yield* runSetup(options({ dryRun: true })).pipe(Effect.withConfigProvider(fake.config))).toBe(0)
      expect(printed.join('\n')).toContain('WARNING Writing the file back changes more than its spacing')
      expect(readSettings(fake.home)).toBe(original)

      writeSettings(fake.home, before)
      const plain = captureConsole()
      expect(yield* runSetup(options({ dryRun: true })).pipe(Effect.withConfigProvider(fake.config))).toBe(0)
      expect(plain.join('\n')).not.toContain('Writing the file back')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('says so, and changes nothing, when vcs.knownCheckouts is full', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const known = Array.from({ length: 200 }, (_, index) => '/synthetic/known/' + String(index))
      const original = JSON.stringify({ targets: { t3: yield* thisProgramTarget }, vcs: { knownCheckouts: known } })
      writeSettings(fake.home, original)
      const printed = captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(fake.config))).toBe(0)
      const text = printed.join('\n')
      expect(text).toContain('WARNING The target t3 matches, but vcs.knownCheckouts is full. Nothing to change.')
      expect(text).toContain('vcs.knownCheckouts can hold at most 200 entries, so these 3 T3 project folders are left out.')
      expect(readSettings(fake.home)).toBe(original)
      expect(backups(fake.home)).toStrictEqual([])
    }).pipe(Effect.provide(platform)))

  it.scopedLive('refuses a settings file that is not valid JSON, or cannot be read', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      writeSettings(fake.home, '{ broken')
      const printed = captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(fake.config))).toBe(1)
      expect(printed.join('\n')).toContain('FAIL    ' + settingsPath(fake.home) + ' is not valid JSON. Fix the file, or move it away, then run setup again.')
      expect(printed.join('\n')).toContain('INFO    The worker\'s settings file was not changed.')
      expect(readSettings(fake.home)).toBe('{ broken')
      expect(folderFiles(fake.home)).toStrictEqual(['config.json'])

      const unreadable = yield* makeFakeT3()
      mkdirSync(settingsPath(unreadable.home), { recursive: true })
      const again = captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(unreadable.config))).toBe(1)
      expect(again.join('\n')).toContain('FAIL    ' + settingsPath(unreadable.home) + ' could not be read:')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('asks for --yes when there is no terminal, and changes nothing', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      const printed = captureConsole()
      expect(yield* runSetup(options()).pipe(Effect.withConfigProvider(fake.config))).toBe(1)
      const text = printed.join('\n')
      expect(text).toContain('  Add the target t3 to targets:')
      expect(text).toContain('FAIL    Setup asks before it changes anything, and this is not a terminal where it can ask. Run it again with --yes to make these changes.')
      expect(readSettings(fake.home)).toBe(before)
    }).pipe(Effect.provide(platform)))

  it.scopedLive('stops with the doctor\'s sentence when T3 Code is not usable, and changes nothing', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const before = originalSettings(join(homes.home, 'src'))
      writeSettings(homes.home, before)
      const printed = captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(homes.config))).toBe(1)
      expect(printed.join('\n')).toContain('FAIL    T3 Code is not running: it has not written')
      expect(readSettings(homes.home)).toBe(before)
      expect(backups(homes.home)).toStrictEqual([])

      const refusing = yield* makeFakeT3({ refuse: { step: 'register', status: 403 } })
      const again = captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(refusing.config))).toBe(1)
      expect(again.join('\n')).toContain('FAIL    T3 Code refused the sign-in at the register step (status 403).')
      expect(existsSync(settingsPath(refusing.home))).toBe(false)

      const withoutBinary = yield* makeFakeT3({ withoutBinary: true })
      const third = captureConsole()
      expect(yield* runSetup(options({ yes: true })).pipe(Effect.withConfigProvider(withoutBinary.config))).toBe(1)
      expect(third.join('\n')).toContain('FAIL    The t3 command was not found')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('warns when T3 offers no models, and goes on', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3({ capabilities: { providers: [] } })
      const printed = captureConsole()
      expect(yield* runSetup(options({ dryRun: true })).pipe(Effect.withConfigProvider(fake.config))).toBe(0)
      expect(printed.join('\n')).toContain('WARNING T3 Code offers no models that Linear could use (T3_LINEAR_MODELS=favorites).')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('refuses a target name it must not use', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const printed = captureConsole()
      expect(yield* runSetup(options({ yes: true, name: 'claude' })).pipe(Effect.withConfigProvider(fake.config))).toBe(1)
      expect(printed.join('\n')).toContain('FAIL    The target name claude belongs to one of the worker\'s built-in agents; choose another with --name.')
      expect(fake.requests).toStrictEqual([])
    }).pipe(Effect.provide(platform)))

  it.scopedLive('removes only the target with --remove, after a backup, without asking T3', () =>
    Effect.gen(function* () {
      const homes = yield* makeEmptyHomes()
      const original = JSON.stringify({ targets: { claude: { enabled: true }, t3: { enabled: true, backend: 'acp' } }, vcs: { knownCheckouts: ['/synthetic/src'] } })
      writeSettings(homes.home, original)

      const dry = captureConsole()
      expect(yield* runSetup(options({ remove: true, dryRun: true })).pipe(Effect.withConfigProvider(homes.config))).toBe(0)
      expect(dry.join('\n')).toContain('  Remove the target t3:')
      expect(readSettings(homes.home)).toBe(original)

      const printed = captureConsole()
      expect(yield* runSetup(options({ remove: true, yes: true })).pipe(Effect.withConfigProvider(homes.config))).toBe(0)
      expect(JSON.parse(readSettings(homes.home))).toStrictEqual({ targets: { claude: { enabled: true } }, vcs: { knownCheckouts: ['/synthetic/src'] } })
      const [backup] = backups(homes.home)
      expect(readFileSync(join(settingsFolder(homes.home), backup ?? ''), 'utf8')).toBe(original)
      const text = printed.join('\n')
      expect(text).toContain('OK      Removed the target t3 from ' + settingsPath(homes.home) + '. vcs.knownCheckouts was left as it is.')
      expect(text).toContain('To undo, copy ')

      const again = captureConsole()
      expect(yield* runSetup(options({ remove: true, yes: true })).pipe(Effect.withConfigProvider(homes.config))).toBe(0)
      expect(again.join('\n')).toContain('OK      The worker settings have no target t3, so there is nothing to remove.')
      expect(backups(homes.home)).toHaveLength(1)

      const missing = yield* makeEmptyHomes()
      const fourth = captureConsole()
      expect(yield* runSetup(options({ remove: true })).pipe(Effect.withConfigProvider(missing.config))).toBe(0)
      expect(fourth.join('\n')).toContain('nothing to remove')
    }).pipe(Effect.provide(platform)))

  it.scopedLive('runs as a command and sets exit code 1 when it changes nothing for want of a terminal', () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeT3()
      const before = originalSettings(fake.projectFolder('src'))
      writeSettings(fake.home, before)
      const printed = captureConsole()
      yield* cli(['node', 't3-linear-worker', 'setup', '--dry-run']).pipe(Effect.withConfigProvider(fake.config))
      expect(printed.join('\n')).toContain('This was a dry run, so nothing was changed.')
      expect(process.exitCode).toBeUndefined()

      // Standard output is a terminal and standard input is not, as with `setup < answers.txt`:
      // setup must not read the question's answer from the redirected input.
      const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
      const withInputTerminal = (isTTY: boolean, terminal: ReturnType<typeof answering>) => {
        Object.defineProperty(process.stdin, 'isTTY', { value: isTTY, configurable: true })
        return cli(['node', 't3-linear-worker', 'setup']).pipe(
          Effect.provide(terminal.layer),
          Effect.withConfigProvider(fake.config),
          Effect.ensuring(Effect.sync(() => {
            if (descriptor === undefined) Reflect.deleteProperty(process.stdin, 'isTTY')
            else Object.defineProperty(process.stdin, 'isTTY', descriptor)
          })),
        )
      }
      const redirected = answering(['y'])
      yield* withInputTerminal(false, redirected)
      expect(redirected.asked()).toBe(0)
      expect(process.exitCode).toBe(1)
      expect(printed.join('\n')).toContain('Run it again with --yes to make these changes.')
      expect(readSettings(fake.home)).toBe(before)

      // With both a terminal, it asks there, and a no changes nothing.
      process.exitCode = undefined
      const both = answering(['n'])
      yield* withInputTerminal(true, both)
      expect(both.asked()).toBe(1)
      expect(process.exitCode).toBe(1)
      expect(readSettings(fake.home)).toBe(before)
    }).pipe(Effect.provide(platform)))
})
