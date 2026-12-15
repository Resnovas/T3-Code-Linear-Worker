/**
 * @file tests/src/setup-plan.spec.ts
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
import { Either } from 'effect'
import {
  applyRemoval,
  applySetup,
  backupPath,
  checkoutsToAdd,
  describeRemoval,
  describeSetup,
  existingTarget,
  isJsonObject,
  isSetUp,
  leftOutLines,
  MAX_KNOWN_CHECKOUTS,
  parseSettings,
  planSetup,
  renderSettings,
  rewriteChangesMore,
  targetDifferences,
  targetEntry,
  targetNameProblem,
} from '../../src/setup-plan.js'

const entry = targetEntry('/synthetic/bin/node', '/synthetic/worker/dist/bin.js')
const input = (projectFolders: ReadonlyArray<string>) => ({ name: 't3', entry, projectFolders, home: '/synthetic/home', platform: 'linux' as const })

describe('targetNameProblem', () => {
  it('accepts letters, digits, - and _, and refuses built-in agent names in any case', () => {
    expect(targetNameProblem('t3')).toBeUndefined()
    expect(targetNameProblem('T3_work-2')).toBeUndefined()
    expect(targetNameProblem('t3 code')).toBe('The target name "t3 code" may only hold letters, digits, - and _.')
    expect(targetNameProblem('')).toContain('may only hold letters')
    expect(targetNameProblem('../t3')).toContain('may only hold letters')
    for (const name of ['claude', 'codex', 'opencode', 'antigravity', 'Claude']) {
      expect(targetNameProblem(name)).toBe('The target name ' + name + ' belongs to one of the worker\'s built-in agents; choose another with --name.')
    }
  })

  it('refuses names that JSON or JavaScript would not keep as an ordinary key in its place', () => {
    expect(targetNameProblem('10')).toBe('The target name 10 is only digits, which would move it to the front of targets; choose a name with a letter in it.')
    expect(targetNameProblem('__proto__')).toBe('The target name __proto__ cannot be stored as an ordinary key; choose another with --name.')
    expect(targetNameProblem('t10')).toBeUndefined()
    expect(targetNameProblem('toString')).toBeUndefined()
    expect(targetNameProblem('constructor')).toBeUndefined()
  })
})

describe('parseSettings', () => {
  it('accepts a JSON object whose targets and vcs have the worker\'s shape', () => {
    expect(parseSettings('{"channel":"prod","targets":{},"vcs":{"knownCheckouts":["~/src"]}}')).toStrictEqual(Either.right({ channel: 'prod', targets: {}, vcs: { knownCheckouts: ['~/src'] } }))
    expect(parseSettings('{"vcs":{"provider":"git"}}')).toStrictEqual(Either.right({ vcs: { provider: 'git' } }))
  })

  it('names what is wrong with a file setup must not change', () => {
    expect(parseSettings('{ broken')).toStrictEqual(Either.left('is not valid JSON'))
    expect(parseSettings('[1]')).toStrictEqual(Either.left('does not hold a JSON object'))
    expect(parseSettings('null')).toStrictEqual(Either.left('does not hold a JSON object'))
    expect(parseSettings('{"targets":[]}')).toStrictEqual(Either.left('has a targets value that is not an object'))
    expect(parseSettings('{"vcs":"git"}')).toStrictEqual(Either.left('has a vcs value that is not an object'))
    expect(parseSettings('{"vcs":{"knownCheckouts":"~/src"}}')).toStrictEqual(Either.left('has a vcs.knownCheckouts value that is not a list of folders'))
    expect(parseSettings('{"vcs":{"knownCheckouts":[1]}}')).toStrictEqual(Either.left('has a vcs.knownCheckouts value that is not a list of folders'))
  })

  it('tells objects from arrays and null', () => {
    expect(isJsonObject({})).toBe(true)
    expect(isJsonObject([])).toBe(false)
    expect(isJsonObject(null)).toBe(false)
    expect(isJsonObject('x')).toBe(false)
  })
})

describe('planSetup', () => {
  it('adds a new target and the folders the known checkouts miss', () => {
    const plan = planSetup({ vcs: { knownCheckouts: ['/synthetic/src'] } }, input(['/synthetic/src/one', '/synthetic/elsewhere/two']))
    expect(plan).toStrictEqual({ name: 't3', entry, replaces: false, targetChanges: [], checkoutsToAdd: ['/synthetic/elsewhere/two'], checkoutsLeftOut: [] })
    expect(isSetUp(plan)).toBe(false)
    expect(planSetup(undefined, input([])).replaces).toBe(false)
  })

  it('finds nothing to do when the target matches and every folder is covered', () => {
    const plan = planSetup({ targets: { t3: { args: ['/synthetic/worker/dist/bin.js'], executable: '/synthetic/bin/node', backend: 'acp', enabled: true } } }, input([]))
    expect(plan.replaces).toBe(true)
    expect(plan.targetChanges).toStrictEqual([])
    expect(isSetUp(plan)).toBe(true)
  })

  it('replaces an existing target, keeps the user\'s own settings and lists every difference', () => {
    const previous = { enabled: false, extends: 'claude', executable: 'node', env: { T3_LINEAR_MODELS: 'all' }, allowUntrustedRefs: true, setup: { executable: '/synthetic/setup' } }
    const plan = planSetup({ targets: { t3: previous } }, input([]))
    expect(plan.entry).toStrictEqual({ ...entry, env: { T3_LINEAR_MODELS: 'all' }, allowUntrustedRefs: true, setup: { executable: '/synthetic/setup' } })
    expect(plan.targetChanges).toStrictEqual([
      'enabled: false -> true',
      'backend: "acp" is added',
      'executable: "node" -> "/synthetic/bin/node"',
      'args: ["/synthetic/worker/dist/bin.js"] is added',
      'extends: "claude" is removed',
    ])
    expect(isSetUp(plan)).toBe(false)
  })

  it('sees only the file\'s own targets, never names every object has', () => {
    for (const name of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
      expect(existingTarget({ targets: {} }, name)).toBeUndefined()
      const plan = planSetup({ targets: {} }, { ...input([]), name })
      expect(plan.replaces).toBe(false)
      expect(plan.targetChanges).toStrictEqual([])
      expect(renderSettings(applySetup({ targets: {} }, plan))).toBe('{\n  "targets": {\n    "' + name + '": ' + JSON.stringify(entry, null, 2).replaceAll('\n', '\n    ') + '\n  }\n}\n')
    }
    expect(existingTarget({ targets: { toString: { enabled: true } } }, 'toString')).toStrictEqual({ enabled: true })
    expect(targetDifferences({ toString: 1 }, entry)).toContain('toString: 1 is removed')
  })

  it('stores even a name JavaScript treats specially as an ordinary key', () => {
    const plan = planSetup({ targets: {} }, { ...input([]), name: '__proto__' })
    expect(renderSettings(applySetup({ targets: {} }, plan))).toContain('"__proto__": {')
  })

  it('adds only as many folders as vcs.knownCheckouts can hold, and lists the rest', () => {
    const known = Array.from({ length: MAX_KNOWN_CHECKOUTS - 1 }, (_, index) => '/synthetic/known/' + String(index))
    const folders = ['/synthetic/new/a', '/synthetic/new/b', '/synthetic/new/c']
    const plan = planSetup({ vcs: { knownCheckouts: known } }, input(folders))
    expect(MAX_KNOWN_CHECKOUTS).toBe(200)
    expect(plan.checkoutsToAdd).toStrictEqual(['/synthetic/new/a'])
    expect(plan.checkoutsLeftOut).toStrictEqual(['/synthetic/new/b', '/synthetic/new/c'])
    expect((applySetup({ vcs: { knownCheckouts: known } }, plan)['vcs'] as { knownCheckouts: Array<string> }).knownCheckouts).toHaveLength(MAX_KNOWN_CHECKOUTS)

    const full = planSetup({ targets: { t3: entry }, vcs: { knownCheckouts: [...known, '/synthetic/known/last'] } }, input(folders))
    expect(full.checkoutsToAdd).toStrictEqual([])
    expect(full.checkoutsLeftOut).toStrictEqual(folders)
    expect(isSetUp(full)).toBe(true)
    const text = describeSetup(full, '/synthetic/config.json', true).join('\n')
    expect(text).not.toContain('Every T3 project folder is already in vcs.knownCheckouts.')
    expect(text).toContain('  vcs.knownCheckouts can hold at most 200 entries, so these 3 T3 project folders are left out. Remove entries you no longer need, then run setup again:\n    /synthetic/new/a')
    expect(leftOutLines([])).toStrictEqual([])
  })

  it('replaces a target that is not an object at all', () => {
    const plan = planSetup({ targets: { t3: 'odd' } }, input([]))
    expect(plan.entry).toStrictEqual(entry)
    expect(plan.targetChanges).toStrictEqual(['the current value "odd" is not a target entry, so all of it is replaced'])
    expect(targetDifferences(null, entry)).toHaveLength(1)
  })
})

describe('checkoutsToAdd', () => {
  it('adds each uncovered folder once, as an absolute path, following the doctor\'s rule', () => {
    const folders = ['/synthetic/a', '/synthetic/a/', '/synthetic/src/b', '/synthetic/home/code/c', '/synthetic/a/d', '/synthetic/x/../e']
    expect(checkoutsToAdd(folders, ['/synthetic/src', '~/code'], '/synthetic/home', 'linux')).toStrictEqual(['/synthetic/a', '/synthetic/e'])
    expect(checkoutsToAdd(['/synthetic/Src/b'], ['/synthetic/src'], '/synthetic/home', 'linux')).toStrictEqual(['/synthetic/Src/b'])
  })

  it('compares without regard to case on Windows and macOS', () => {
    const windows = ['C:\\Work\\one', 'c:\\work\\ONE', 'C:/Work/one/', 'C:\\Users\\synthetic\\SRC\\two', 'D:\\other']
    expect(checkoutsToAdd(windows, ['~\\src'], 'C:\\Users\\Synthetic', 'win32')).toStrictEqual(['C:\\Work\\one', 'D:\\other'])
    expect(checkoutsToAdd(['/Synthetic/Work/one', '/synthetic/work/ONE'], ['/synthetic/SRC'], '/Users/synthetic', 'darwin')).toStrictEqual(['/Synthetic/Work/one'])
    expect(checkoutsToAdd(['/synthetic/src/one'], ['/Synthetic/Src'], '/Users/synthetic', 'darwin')).toStrictEqual([])
  })
})

describe('applySetup', () => {
  it('changes only the target and the known checkouts, keeping every other key in its place', () => {
    const settings = { channel: 'beta', targets: { claude: { enabled: false }, t3: { enabled: false } }, vcs: { provider: 'jj', knownCheckouts: ['~/src'] }, telemetry: false }
    const before = structuredClone(settings)
    const plan = planSetup(settings, input(['/synthetic/new']))
    const next = applySetup(settings, plan)
    expect(settings).toStrictEqual(before)
    expect(next).toStrictEqual({
      channel: 'beta',
      targets: { claude: { enabled: false }, t3: entry },
      vcs: { provider: 'jj', knownCheckouts: ['~/src', '/synthetic/new'] },
      telemetry: false,
    })
    expect(Object.keys(next)).toStrictEqual(['channel', 'targets', 'vcs', 'telemetry'])
    expect(Object.keys(next['targets'] as object)).toStrictEqual(['claude', 't3'])
    expect(Object.keys(next['vcs'] as object)).toStrictEqual(['provider', 'knownCheckouts'])
  })

  it('adds the objects it needs at the end, and leaves vcs alone with no folders to add', () => {
    expect(applySetup(undefined, planSetup(undefined, input(['/synthetic/new'])))).toStrictEqual({ targets: { t3: entry }, vcs: { knownCheckouts: ['/synthetic/new'] } })
    expect(applySetup({ vcs: { provider: 'git' } }, planSetup({}, input(['/synthetic/new'])))).toStrictEqual({ vcs: { provider: 'git', knownCheckouts: ['/synthetic/new'] }, targets: { t3: entry } })
    expect(applySetup({ channel: 'prod' }, planSetup({}, input([])))).toStrictEqual({ channel: 'prod', targets: { t3: entry } })
  })

  it('renders two-space JSON with a closing newline', () => {
    expect(renderSettings({ b: 1, a: [2] })).toBe('{\n  "b": 1,\n  "a": [\n    2\n  ]\n}\n')
  })

  it('tells when writing the file back changes more than its spacing', () => {
    const same = '{\n    "channel": "prod",\t"targets": { "claude": {} },\r\n "note": "a  b \\" c"\n}'
    expect(rewriteChangesMore(same, { channel: 'prod', targets: { claude: {} }, note: 'a  b " c' })).toBe(false)
    expect(rewriteChangesMore('{"targets":{"claude":{},"2":{}}}', JSON.parse('{"targets":{"claude":{},"2":{}}}'))).toBe(true)
    expect(rewriteChangesMore('{"a":1,"a":2}', JSON.parse('{"a":1,"a":2}'))).toBe(true)
    expect(rewriteChangesMore('{"a":1.0}', { a: 1 })).toBe(true)
    expect(rewriteChangesMore('{"a":"\\u00e9"}', { a: '\u00e9' })).toBe(true)
  })
})

describe('removal', () => {
  it('removes only the named target and leaves the known checkouts', () => {
    const settings = { targets: { claude: {}, t3: entry, other: {} }, vcs: { knownCheckouts: ['/synthetic/a'] } }
    expect(applyRemoval(settings, 't3')).toStrictEqual({ targets: { claude: {}, other: {} }, vcs: { knownCheckouts: ['/synthetic/a'] } })
    expect(settings.targets.t3).toBe(entry)
    expect(applyRemoval({ channel: 'prod' }, 't3')).toStrictEqual({ channel: 'prod' })
    expect(existingTarget(settings, 't3')).toBe(entry)
    expect(existingTarget({ targets: {} }, 't3')).toBeUndefined()
    expect(existingTarget(undefined, 't3')).toBeUndefined()
  })
})

describe('describing the plan', () => {
  const path = '/synthetic/home/.linear/local-coding-worker/config.json'

  it('shows a new target as JSON, each folder, and the backup', () => {
    const text = describeSetup(planSetup({}, input(['/synthetic/new'])), path, true).join('\n')
    expect(text).toContain('Setup will change ' + path + ':')
    expect(text).toContain('  Add the target t3 to targets:\n    {\n      "enabled": true,')
    expect(text).toContain('  Add 1 T3 project folders to vcs.knownCheckouts, so the worker can start sessions in them:\n    /synthetic/new')
    expect(text).toContain('A copy of the file is saved next to it first.')
  })

  it('shows how a replaced target changes, and says when there is no file to back up', () => {
    const text = describeSetup(planSetup({ targets: { t3: { executable: 'node' } } }, input([])), path, false).join('\n')
    expect(text).toContain('Setup will create ' + path + ' with only these settings:')
    expect(text).toContain('  Replace the target t3. What changes:\n    enabled: true is added')
    expect(text).toContain('  The new entry:')
    expect(text).toContain('Every T3 project folder is already in vcs.knownCheckouts.')
    expect(text).toContain('There is no file yet, so there is nothing to back up.')
  })

  it('says when the target stays as it is', () => {
    const text = describeSetup(planSetup({ targets: { t3: entry } }, input(['/synthetic/new'])), path, true).join('\n')
    expect(text).toContain('The target t3 is already set up; it stays as it is.')
  })

  it('shows the target a removal takes out', () => {
    const text = describeRemoval('t3', { enabled: true }, path).join('\n')
    expect(text).toContain('  Remove the target t3:\n    {\n      "enabled": true\n    }')
    expect(text).toContain('vcs.knownCheckouts is left as it is')
  })

  it('names the backup after the UTC time, with no character Windows refuses', () => {
    const backup = backupPath(path, Date.UTC(2026, 11, 15, 22, 5, 9, 42))
    expect(backup).toBe(path + '.bak-20261215T220509.042Z')
    expect(backup.slice(path.length)).not.toMatch(/[<>:"|?*\\/]/)
  })
})
