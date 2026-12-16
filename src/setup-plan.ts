/**
 * @file src/setup-plan.ts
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

import { Either, Schema } from 'effect'
import { posix, win32 } from 'node:path'
import { missingCheckouts } from './worker-settings.js'

// The pure half of `setup`: what to change in the worker's settings file and
// how to describe it. The file is parsed, only `targets.<name>` and
// `vcs.knownCheckouts` are changed, and every other key and value is kept in
// its place, so the worker sees the same settings apart from those two.

/**
 * A parsed JSON object, such as the worker's settings file or one target in it.
 *
 * @example
 * ```ts
 * import type { JsonObject } from './setup-plan.js'
 *
 * const settings: JsonObject = { channel: 'prod', targets: {} }
 * ```
 */
export type JsonObject = { [key: string]: unknown }

/** The built-in agents of the worker, whose names a custom target may not take. */
const BUILT_IN_TARGETS: ReadonlyArray<string> = ['claude', 'codex', 'opencode', 'antigravity']

/**
 * The most entries the worker accepts in `vcs.knownCheckouts`; a longer list
 * makes the whole file invalid, so setup never writes one.
 *
 * @example
 * ```ts
 * import { MAX_KNOWN_CHECKOUTS } from './setup-plan.js'
 *
 * MAX_KNOWN_CHECKOUTS // => 200
 * ```
 */
export const MAX_KNOWN_CHECKOUTS = 200

/** The target keys that setup keeps when it replaces an entry: valid on a custom ACP target, and the user's own. */
const KEPT_TARGET_KEYS: ReadonlyArray<string> = ['env', 'allowUntrustedRefs', 'setup']

/** Accepts any JSON text and gives the value it holds, without throwing. */
const decodeJson = Schema.decodeUnknownEither(Schema.parseJson())

/**
 * Tells whether a value is a JSON object: not null and not an array.
 *
 * @example
 * ```ts
 * import { isJsonObject } from './setup-plan.js'
 *
 * isJsonObject({ a: 1 }) // => true
 * isJsonObject([1]) // => false
 * ```
 * @param value - Any parsed JSON value.
 * @returns True when the value is an object with string keys.
 */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Checks a target name: letters, digits, `-` and `_` only, and not one of the
 * worker's built-in agents, whose entries setup must never overwrite. A name
 * of digits alone is refused, because JSON tools move such keys to the front
 * of their object, and so is `__proto__`, which JavaScript does not store as
 * an ordinary key.
 *
 * @example
 * ```ts
 * import { targetNameProblem } from './setup-plan.js'
 *
 * targetNameProblem('t3') // => undefined
 * targetNameProblem('claude') // => 'The target name claude belongs to one of the worker\'s built-in agents; choose another with --name.'
 * ```
 * @param name - The name given with `--name`, or `t3`.
 * @returns A sentence saying what is wrong, or undefined when the name can be used.
 */
export function targetNameProblem(name: string): string | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return 'The target name ' + JSON.stringify(name) + ' may only hold letters, digits, - and _.'
  if (BUILT_IN_TARGETS.includes(name.toLowerCase())) return 'The target name ' + name + ' belongs to one of the worker\'s built-in agents; choose another with --name.'
  if (/^[0-9]+$/.test(name)) return 'The target name ' + name + ' is only digits, which would move it to the front of targets; choose a name with a letter in it.'
  if (name === '__proto__') return 'The target name __proto__ cannot be stored as an ordinary key; choose another with --name.'
  return undefined
}

/**
 * Parses the text of the worker's settings file. The file must be a JSON
 * object, and `targets`, `vcs` and `vcs.knownCheckouts`, when present, must
 * have the shape the worker writes, because setup changes them.
 *
 * @example
 * ```ts
 * import { Either } from 'effect'
 * import { parseSettings } from './setup-plan.js'
 *
 * Either.isRight(parseSettings('{"channel":"prod"}')) // => true
 * parseSettings('{ broken') // => Either.left('is not valid JSON')
 * ```
 * @param text - The file's text.
 * @returns The settings, or the end of a sentence saying why setup cannot change them.
 */
export function parseSettings(text: string): Either.Either<JsonObject, string> {
  const parsed = decodeJson(text)
  if (Either.isLeft(parsed)) return Either.left('is not valid JSON')
  const settings = parsed.right
  if (!isJsonObject(settings)) return Either.left('does not hold a JSON object')
  if (settings['targets'] !== undefined && !isJsonObject(settings['targets'])) return Either.left('has a targets value that is not an object')
  const vcs = settings['vcs']
  if (vcs === undefined) return Either.right(settings)
  if (!isJsonObject(vcs)) return Either.left('has a vcs value that is not an object')
  const known = vcs['knownCheckouts']
  if (known !== undefined && (!Array.isArray(known) || !known.every(isString))) return Either.left('has a vcs.knownCheckouts value that is not a list of folders')
  return Either.right(settings)
}

/**
 * Tells whether a value is a string.
 *
 * @param value - Any value.
 * @returns True for a string.
 */
function isString(value: unknown): value is string {
  return typeof value === 'string'
}

/**
 * Removes the spaces, tabs and line breaks between the tokens of JSON text,
 * leaving everything inside strings as it is.
 *
 * @param text - The text of a JSON document, as read from the file.
 * @returns The same text with no whitespace outside strings.
 */
function compactJson(text: string): string {
  let compact = ''
  let inString = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index)
    if (inString) {
      compact += character
      if (character === '\\') {
        compact += text.charAt(index + 1)
        index += 1
      } else if (character === '"') inString = false
    } else if (character === '"') {
      inString = true
      compact += character
    } else if (!' \t\n\r'.includes(character)) compact += character
  }
  return compact
}

/**
 * Tells whether writing the settings back changes more of the file than its
 * spacing. Parsing and writing JSON moves keys made only of digits to the
 * front of their object, keeps only the last of two equal keys, and writes
 * numbers such as `1.0` and escapes such as `\u00e9` in their plain form.
 *
 * @example
 * ```ts
 * import { rewriteChangesMore } from './setup-plan.js'
 *
 * rewriteChangesMore('{ "a": 1 }', { a: 1 }) // => false
 * rewriteChangesMore('{"a":1.0}', { a: 1 }) // => true
 * ```
 * @param text - The file's text.
 * @param settings - The settings {@link parseSettings} read from it.
 * @returns True when the rewritten file differs in more than spacing.
 */
export function rewriteChangesMore(text: string, settings: JsonObject): boolean {
  return compactJson(text) !== JSON.stringify(settings)
}

/**
 * Writes settings back as the worker's file: two-space indentation and a
 * closing newline. Keys keep the order they were parsed in.
 *
 * @example
 * ```ts
 * import { renderSettings } from './setup-plan.js'
 *
 * renderSettings({ channel: 'prod' }) // => '{\n  "channel": "prod"\n}\n'
 * ```
 * @param settings - The settings to write.
 * @returns The file's new text.
 */
export function renderSettings(settings: JsonObject): string {
  return JSON.stringify(settings, null, 2) + '\n'
}

/**
 * The target entry setup writes: this program started by Node, both by
 * absolute path, as `doctor --print-target` prints it.
 *
 * @example
 * ```ts
 * import { targetEntry } from './setup-plan.js'
 *
 * targetEntry('/usr/bin/node', '/opt/worker/dist/bin.js')
 * // => { enabled: true, backend: 'acp', executable: '/usr/bin/node', args: ['/opt/worker/dist/bin.js'] }
 * ```
 * @param executable - The absolute path of Node.
 * @param script - The absolute path of this program's script.
 * @returns The entry for `targets.<name>`.
 */
export function targetEntry(executable: string, script: string): JsonObject {
  return { enabled: true, backend: 'acp', executable, args: [script] }
}

/**
 * Everything setup will change, worked out before it asks.
 *
 * @example
 * ```ts
 * import type { SetupPlan } from './setup-plan.js'
 *
 * const plan: SetupPlan = { name: 't3', entry: {}, replaces: false, targetChanges: [], checkoutsToAdd: [], checkoutsLeftOut: [] }
 * ```
 */
export interface SetupPlan {
  /** The target's name in `targets`. */
  readonly name: string
  /** The entry the target will have. */
  readonly entry: JsonObject
  /** Whether a target of that name exists and is replaced. */
  readonly replaces: boolean
  /** How an existing target changes, one line per key; empty when it already matches. */
  readonly targetChanges: ReadonlyArray<string>
  /** The folders to add to `vcs.knownCheckouts`, absolute, in T3's order. */
  readonly checkoutsToAdd: ReadonlyArray<string>
  /** The uncovered folders that do not fit, because the list would pass {@link MAX_KNOWN_CHECKOUTS}. */
  readonly checkoutsLeftOut: ReadonlyArray<string>
}

/**
 * What setup needs to plan: the target it would write and T3's project folders.
 *
 * @example
 * ```ts
 * import type { SetupInput } from './setup-plan.js'
 *
 * const input: SetupInput = { name: 't3', entry: {}, projectFolders: ['/h/src/a'], home: '/h', platform: 'linux' }
 * ```
 */
export interface SetupInput {
  /** The target's name in `targets`. */
  readonly name: string
  /** The entry from {@link targetEntry}. */
  readonly entry: JsonObject
  /** The workspace folder of each T3 project. */
  readonly projectFolders: ReadonlyArray<string>
  /** The user's home folder, for `~` entries. */
  readonly home: string
  /** The operating system whose path rules apply. */
  readonly platform: NodeJS.Platform
}

/**
 * Works out what setup changes in the settings: the target entry, keeping an
 * existing entry's `env`, `allowUntrustedRefs` and `setup`, and the T3 project
 * folders `vcs.knownCheckouts` does not cover yet, as many as fit within
 * {@link MAX_KNOWN_CHECKOUTS} entries.
 *
 * @example
 * ```ts
 * import { planSetup, targetEntry } from './setup-plan.js'
 *
 * const entry = targetEntry('/usr/bin/node', '/opt/worker/dist/bin.js')
 * const plan = planSetup({ vcs: { knownCheckouts: ['~/src'] } }, { name: 't3', entry, projectFolders: ['/h/src/a', '/h/b'], home: '/h', platform: 'linux' })
 * plan.checkoutsToAdd // => ['/h/b']
 * ```
 * @param settings - The current settings, or undefined when the file does not exist.
 * @param input - The target and T3's project folders.
 * @returns The plan; nothing needs to change when it has no target changes and no folders to add and it does not add a target.
 */
export function planSetup(settings: JsonObject | undefined, input: SetupInput): SetupPlan {
  const previous = existingTarget(settings, input.name)
  const entry = mergeTarget(previous, input.entry)
  const known = knownCheckoutsOf(settings)
  const missing = checkoutsToAdd(input.projectFolders, known, input.home, input.platform)
  const room = Math.max(0, MAX_KNOWN_CHECKOUTS - known.length)
  return {
    name: input.name,
    entry,
    replaces: previous !== undefined,
    targetChanges: previous === undefined ? [] : targetDifferences(previous, entry),
    checkoutsToAdd: missing.slice(0, room),
    checkoutsLeftOut: missing.slice(room),
  }
}

/**
 * Tells whether a plan writes nothing, because the target is already as
 * setup would write it and no folder is to be added. Folders that do not fit
 * in `vcs.knownCheckouts` are in `checkoutsLeftOut` even then.
 *
 * @example
 * ```ts
 * import { isSetUp } from './setup-plan.js'
 *
 * isSetUp({ name: 't3', entry: {}, replaces: true, targetChanges: [], checkoutsToAdd: [], checkoutsLeftOut: [] }) // => true
 * ```
 * @param plan - The plan from {@link planSetup}.
 * @returns True when there is nothing to write.
 */
export function isSetUp(plan: SetupPlan): boolean {
  return plan.replaces && plan.targetChanges.length === 0 && plan.checkoutsToAdd.length === 0
}

/**
 * Builds the new target entry from the existing one: the keys setup manages
 * are set, and the user's own settings that suit a custom ACP target are kept.
 *
 * @param previous - The existing entry, of any shape, or undefined.
 * @param entry - The entry from {@link targetEntry}.
 * @returns The entry to write.
 */
function mergeTarget(previous: unknown, entry: JsonObject): JsonObject {
  const merged: JsonObject = { ...entry }
  if (!isJsonObject(previous)) return merged
  for (const key of KEPT_TARGET_KEYS) if (previous[key] !== undefined) merged[key] = previous[key]
  return merged
}

/**
 * Reads `vcs.knownCheckouts` from settings that {@link parseSettings} accepted.
 *
 * @param settings - The settings, or undefined.
 * @returns The entries, or none.
 */
function knownCheckoutsOf(settings: JsonObject | undefined): ReadonlyArray<string> {
  const vcs = settings?.['vcs']
  if (!isJsonObject(vcs)) return []
  const known = vcs['knownCheckouts']
  return Array.isArray(known) ? known.filter(isString) : []
}

/**
 * Lists the folders to add to `vcs.knownCheckouts`: each T3 project folder
 * that is not covered, as an absolute path, once. A folder counts as covered
 * by the same rule as `doctor` uses, {@link missingCheckouts}, so a folder
 * already present in any equivalent form, or added earlier in the list, is
 * never added again.
 *
 * @example
 * ```ts
 * import { checkoutsToAdd } from './setup-plan.js'
 *
 * checkoutsToAdd(['/h/a', '/h/a/', '/h/src/b'], ['~/src'], '/h', 'linux') // => ['/h/a']
 * checkoutsToAdd(['C:\\Work\\x', 'c:\\work\\X'], [], 'C:\\Users\\u', 'win32') // => ['C:\\Work\\x']
 * ```
 * @param projectFolders - The workspace folder of each T3 project.
 * @param knownCheckouts - The worker's `vcs.knownCheckouts` entries.
 * @param home - The user's home folder, for `~` entries.
 * @param platform - The operating system whose path rules apply.
 * @returns The folders to add, in T3's order.
 */
export function checkoutsToAdd(
  projectFolders: ReadonlyArray<string>,
  knownCheckouts: ReadonlyArray<string>,
  home: string,
  platform: NodeJS.Platform,
): ReadonlyArray<string> {
  const path = platform === 'win32' ? win32 : posix
  const covered = [...knownCheckouts]
  const added: Array<string> = []
  for (const folder of projectFolders) {
    // Checked against the entries added so far too, so two spellings of one folder add it once.
    if (missingCheckouts([folder], covered, home, platform).length === 0) continue
    const absolute = path.resolve(folder)
    covered.push(absolute)
    added.push(absolute)
  }
  return added
}

/**
 * Describes how an existing target entry changes, one line per key that is
 * added, changed or removed.
 *
 * @example
 * ```ts
 * import { targetDifferences } from './setup-plan.js'
 *
 * targetDifferences({ enabled: false, extends: 'claude' }, { enabled: true })
 * // => ['enabled: false -> true', 'extends: "claude" is removed']
 * ```
 * @param previous - The existing entry, of any shape.
 * @param entry - The entry setup will write.
 * @returns The lines; empty when the entries hold the same values.
 */
export function targetDifferences(previous: unknown, entry: JsonObject): ReadonlyArray<string> {
  if (!isJsonObject(previous)) return ['the current value ' + JSON.stringify(previous) + ' is not a target entry, so all of it is replaced']
  const lines: Array<string> = []
  for (const key of Object.keys(entry)) {
    const before = previous[key]
    const after = JSON.stringify(entry[key])
    if (before === undefined) lines.push(key + ': ' + after + ' is added')
    else if (JSON.stringify(before) !== after) lines.push(key + ': ' + JSON.stringify(before) + ' -> ' + after)
  }
  for (const key of Object.keys(previous)) {
    if (!Object.hasOwn(entry, key)) lines.push(key + ': ' + JSON.stringify(previous[key]) + ' is removed')
  }
  return lines
}

/**
 * Applies a plan to the settings: sets `targets.<name>` and appends the new
 * folders to `vcs.knownCheckouts`. Every other key keeps its value and its
 * place; new keys go at the end of their object. The input is not changed.
 *
 * @example
 * ```ts
 * import { applySetup, planSetup, renderSettings, targetEntry } from './setup-plan.js'
 *
 * const settings = { channel: 'prod' }
 * const plan = planSetup(settings, { name: 't3', entry: targetEntry('/n', '/s'), projectFolders: [], home: '/h', platform: 'linux' })
 * renderSettings(applySetup(settings, plan)).startsWith('{\n  "channel": "prod",\n  "targets"') // => true
 * ```
 * @param settings - The current settings, or undefined when the file does not exist.
 * @param plan - The plan from {@link planSetup}.
 * @returns The new settings.
 */
export function applySetup(settings: JsonObject | undefined, plan: SetupPlan): JsonObject {
  const next: JsonObject = settings === undefined ? {} : structuredClone(settings)
  const targets = isJsonObject(next['targets']) ? next['targets'] : {}
  // Defined rather than assigned, so no name can reach a setter such as `__proto__`.
  Object.defineProperty(targets, plan.name, { value: plan.entry, enumerable: true, writable: true, configurable: true })
  next['targets'] = targets
  if (plan.checkoutsToAdd.length === 0) return next
  const vcs = isJsonObject(next['vcs']) ? next['vcs'] : {}
  const known = Array.isArray(vcs['knownCheckouts']) ? vcs['knownCheckouts'] : []
  vcs['knownCheckouts'] = [...known, ...plan.checkoutsToAdd]
  next['vcs'] = vcs
  return next
}

/**
 * Removes `targets.<name>` from the settings, leaving everything else,
 * `vcs.knownCheckouts` included, as it is. The input is not changed.
 *
 * @example
 * ```ts
 * import { applyRemoval } from './setup-plan.js'
 *
 * applyRemoval({ targets: { t3: {}, claude: {} } }, 't3') // => { targets: { claude: {} } }
 * ```
 * @param settings - The current settings.
 * @param name - The target's name.
 * @returns The new settings.
 */
export function applyRemoval(settings: JsonObject, name: string): JsonObject {
  const next = structuredClone(settings)
  const targets = next['targets']
  if (isJsonObject(targets)) delete targets[name]
  return next
}

/**
 * Finds the target of a name, for `setup --remove`.
 *
 * @example
 * ```ts
 * import { existingTarget } from './setup-plan.js'
 *
 * existingTarget({ targets: { t3: { enabled: true } } }, 't3') // => { enabled: true }
 * existingTarget(undefined, 't3') // => undefined
 * ```
 * @param settings - The current settings, or undefined when the file does not exist.
 * @param name - The key to look up under `targets`.
 * @returns The entry, of any shape, or undefined when there is none. Only the file's own keys count, never names such as `toString` that every object has.
 */
export function existingTarget(settings: JsonObject | undefined, name: string): unknown {
  const targets = settings?.['targets']
  return isJsonObject(targets) && Object.hasOwn(targets, name) ? targets[name] : undefined
}

/**
 * Indents every line of a JSON value for the plan.
 *
 * @param value - The value to show.
 * @param indent - The spaces before each line.
 * @returns One line per line of the formatted JSON.
 */
function jsonLines(value: unknown, indent: string): ReadonlyArray<string> {
  return JSON.stringify(value, null, 2).split('\n').map(
    /**
     * Puts the indentation in front of one line.
     *
     * @param line - One line of JSON.
     * @returns The indented line.
     */
    (line) => indent + line,
  )
}

/**
 * Describes a setup plan for the terminal, before setup asks: the target
 * entry, how an existing one changes, and each folder to add.
 *
 * @example
 * ```ts
 * import { describeSetup } from './setup-plan.js'
 *
 * const lines = describeSetup({ name: 't3', entry: { enabled: true }, replaces: false, targetChanges: [], checkoutsToAdd: ['/h/b'], checkoutsLeftOut: [] }, '/h/.linear/local-coding-worker/config.json', true)
 * lines[0] // => 'Setup will change /h/.linear/local-coding-worker/config.json:'
 * ```
 * @param plan - The plan from {@link planSetup}.
 * @param path - The settings file.
 * @param exists - Whether the file exists already.
 * @returns The lines to print.
 */
export function describeSetup(plan: SetupPlan, path: string, exists: boolean): ReadonlyArray<string> {
  const lines: Array<string> = [exists ? 'Setup will change ' + path + ':' : 'Setup will create ' + path + ' with only these settings:']
  if (!plan.replaces) {
    lines.push('  Add the target ' + plan.name + ' to targets:')
    lines.push(...jsonLines(plan.entry, '    '))
  } else if (plan.targetChanges.length > 0) {
    lines.push('  Replace the target ' + plan.name + '. What changes:')
    for (const change of plan.targetChanges) lines.push('    ' + change)
    lines.push('  The new entry:')
    lines.push(...jsonLines(plan.entry, '    '))
  } else lines.push('  The target ' + plan.name + ' is already set up; it stays as it is.')
  if (plan.checkoutsToAdd.length === 0 && plan.checkoutsLeftOut.length === 0) lines.push('  Every T3 project folder is already in vcs.knownCheckouts.')
  if (plan.checkoutsToAdd.length > 0) {
    lines.push('  Add ' + String(plan.checkoutsToAdd.length) + ' T3 project folders to vcs.knownCheckouts, so the worker can start sessions in them:')
    for (const folder of plan.checkoutsToAdd) lines.push('    ' + folder)
  }
  lines.push(...leftOutLines(plan.checkoutsLeftOut))
  lines.push(exists ? '  Nothing else in the file changes. A copy of the file is saved next to it first.' : '  There is no file yet, so there is nothing to back up.')
  return lines
}

/**
 * Describes the T3 project folders that do not fit in `vcs.knownCheckouts`.
 *
 * @example
 * ```ts
 * import { leftOutLines } from './setup-plan.js'
 *
 * leftOutLines([]) // => []
 * leftOutLines(['/h/b']).length // => 2
 * ```
 * @param folders - The T3 project folders that did not fit, from `checkoutsLeftOut`.
 * @returns The lines to print; none when no folder was left out.
 */
export function leftOutLines(folders: ReadonlyArray<string>): ReadonlyArray<string> {
  if (folders.length === 0) return []
  return [
    '  vcs.knownCheckouts can hold at most ' + String(MAX_KNOWN_CHECKOUTS) + ' entries, so these ' + String(folders.length) + ' T3 project folders are left out. Remove entries you no longer need, then run setup again:',
    ...folders.map(
      /**
       * Indents one folder.
       *
       * @param folder - An absolute path that did not fit.
       * @returns The indented line.
       */
      (folder) => '    ' + folder,
    ),
  ]
}

/**
 * Describes removing a target for the terminal, before setup asks.
 *
 * @example
 * ```ts
 * import { describeRemoval } from './setup-plan.js'
 *
 * describeRemoval('t3', { enabled: true }, '/h/config.json')[0] // => 'Setup will change /h/config.json:'
 * ```
 * @param name - The target's name.
 * @param previous - The entry that is removed.
 * @param path - The settings file.
 * @returns The lines to print.
 */
export function describeRemoval(name: string, previous: unknown, path: string): ReadonlyArray<string> {
  return [
    'Setup will change ' + path + ':',
    '  Remove the target ' + name + ':',
    ...jsonLines(previous, '    '),
    '  vcs.knownCheckouts is left as it is; remove folders from it by hand if you no longer want them there.',
    '  Nothing else in the file changes. A copy of the file is saved next to it first.',
  ]
}

/**
 * Names the backup of a settings file: the file's own name with
 * `.bak-<UTC time>` after it, in a form every operating system accepts in a
 * file name.
 *
 * @example
 * ```ts
 * import { backupPath } from './setup-plan.js'
 *
 * backupPath('/h/config.json', Date.UTC(2026, 11, 15, 22, 5, 9, 42)) // => '/h/config.json.bak-20261215T220509.042Z'
 * ```
 * @param path - The settings file.
 * @param millis - The time, in milliseconds since the epoch.
 * @returns The backup's path, beside the file.
 */
export function backupPath(path: string, millis: number): string {
  return path + '.bak-' + new Date(millis).toISOString().replace(/[-:]/g, '')
}
