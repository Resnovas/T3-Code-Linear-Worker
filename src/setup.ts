/**
 * @file src/setup.ts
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

import { Command, Options, Prompt } from '@effect/cli'
import { FileSystem, Terminal } from '@effect/platform'
import type { PlatformError } from '@effect/platform/Error'
import { Clock, Console, Data, Effect, Either, Option, Schedule } from 'effect'
import { basename, dirname, join } from 'node:path'
import { buildCatalog } from './catalog.js'
import { cleanupReport } from './doctor.js'
import { homeDirectory, modelsMode } from './environment.js'
import type { T3Project } from './mcp.js'
import {
  applyRemoval,
  applySetup,
  backupPath,
  describeRemoval,
  describeSetup,
  existingTarget,
  isSetUp,
  type JsonObject,
  leftOutLines,
  parseSettings,
  planSetup,
  renderSettings,
  rewriteChangesMore,
  type SetupInput,
  type SetupPlan,
  targetEntry,
  targetNameProblem,
} from './setup-plan.js'
import { T3Client } from './t3-client.js'
import { gitFolders, workerSettingsPath } from './worker-settings.js'

// `setup` writes the worker's settings file, and nothing else: never T3's
// settings. It checks T3 first, shows every change, asks once, and writes
// only after a backup, through a temporary file renamed over the original so
// the worker, which watches the file, never reads half of it.

/**
 * Setup stopped before changing the settings file. The message is one plain
 * sentence for the terminal.
 *
 * @example
 * ```ts
 * import { SetupStopped } from './setup.js'
 *
 * new SetupStopped({ message: 'T3 Code is not running.' })._tag // => 'SetupStopped'
 * ```
 */
export class SetupStopped extends Data.TaggedError('SetupStopped')<{ readonly message: string }> {}

/** The settings file changed after setup planned its change, so the plan no longer fits it. */
class SettingsChanged extends Data.TaggedError('SettingsChanged') {}

/**
 * How `setup` was asked to run.
 *
 * @example
 * ```ts
 * import type { SetupOptions } from './setup.js'
 *
 * const options: SetupOptions = { name: 't3', yes: false, dryRun: true, remove: false, interactive: false }
 * ```
 */
export interface SetupOptions {
  /** The target's name in `targets`; `t3` unless `--name` gives another. */
  readonly name: string
  /** Make the changes without asking (`--yes`). */
  readonly yes: boolean
  /** Print the plan and change nothing (`--dry-run`). */
  readonly dryRun: boolean
  /** Remove the target instead of writing it (`--remove`). */
  readonly remove: boolean
  /** Whether a person can answer the question on this terminal. */
  readonly interactive: boolean
}

/** The status words, padded as `doctor` pads them so the messages line up. */
const LABELS = { ok: 'OK      ', warning: 'WARNING ', fail: 'FAIL    ', info: 'INFO    ' } as const

/** The mode of a settings file setup creates: readable by the user alone, as it can hold secrets. */
const NEW_FILE_MODE = 0o600

/**
 * Prints one line with a status word.
 *
 * @param status - Which status word starts the line.
 * @param text - The sentence after it.
 * @returns An effect that prints the line.
 */
function say(status: keyof typeof LABELS, text: string): Effect.Effect<void> {
  return Console.log(LABELS[status] + text)
}

/**
 * Prints lines as they are.
 *
 * @param lines - The lines to print.
 * @returns An effect that prints them in order.
 */
function print(lines: ReadonlyArray<string>): Effect.Effect<void> {
  return Effect.forEach(
    lines,
    /**
     * Prints one line, without the index that `forEach` also passes.
     *
     * @param line - One line of the output.
     * @returns An effect that prints it.
     */
    (line) => Console.log(line),
    { discard: true },
  )
}

/**
 * Turns any failure with a message into a stop of setup.
 *
 * @param failure - The failure, which already carries a sentence for the user.
 * @param failure.message - The sentence shown to the user.
 * @returns A SetupStopped with the same sentence.
 */
function stop(failure: { readonly message: string }): SetupStopped {
  return new SetupStopped({ message: failure.message })
}

/**
 * The target entry for this program: the running Node and the absolute path
 * of the running script, with links resolved. `doctor --print-target` prints
 * the same entry, and setup writes it.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { thisProgramTarget } from './setup.js'
 *
 * const entry = Effect.runPromise(thisProgramTarget.pipe(Effect.provide(NodeContext.layer)))
 * ```
 */
export const thisProgramTarget: Effect.Effect<JsonObject, PlatformError, FileSystem.FileSystem> = Effect.gen(
  /**
   * Resolves the script path and builds the entry.
   *
   * @returns The entry.
   */
  function* () {
    const fs = yield* FileSystem.FileSystem
    const script = yield* fs.realPath(process.argv[1] ?? '')
    return targetEntry(process.execPath, script)
  },
)

/**
 * Runs the checks of `doctor` that setup depends on, printing each: T3 is
 * running on a loopback address, the `t3` command is found, a sign-in works
 * and its token is revoked, and the model list and projects can be read.
 * The first that fails stops setup with the sentence `doctor` prints.
 *
 * @returns An effect that gives T3's projects.
 */
const checkT3: Effect.Effect<ReadonlyArray<T3Project>, SetupStopped, T3Client> = Effect.gen(
  /**
   * Checks each step in order and stops at the first that fails.
   *
   * @returns T3's projects.
   */
  function* () {
    const t3 = yield* T3Client
    const server = yield* Effect.mapError(t3.locate, stop)
    yield* say('ok', 'T3 Code is running (process ' + String(server.pid) + ').')
    yield* say('ok', 'Its origin ' + server.origin + ' is a loopback address.')
    const binary = yield* Effect.mapError(t3.findBinary, stop)
    yield* say('ok', 'The t3 command is at ' + binary + '.')
    const mode = yield* modelsMode
    const signedIn = yield* Effect.mapError(Effect.scoped(Effect.gen(
      /**
       * Signs in, reads the models and projects, then lets the scope revoke the token.
       *
       * @returns The session, the model list and the projects.
       */
      function* () {
        const session = yield* t3.signIn(server)
        const connection = yield* t3.connect(session)
        const catalog = buildCatalog(yield* t3.capabilities(connection), mode)
        const projects = yield* t3.projects(connection)
        return { session, catalog, projects }
      },
    )), stop)
    yield* say('ok', 'Signed in to T3 Code with a one-time pairing code.')
    if (yield* Effect.isSuccess(t3.connect(signedIn.session))) {
      return yield* new SetupStopped({ message: 'T3 Code still accepts the sign-in token after it was revoked.' })
    }
    yield* say('ok', 'The sign-in token was revoked; T3 Code now refuses it.')
    const count = signedIn.catalog.entries.length
    if (count === 0) yield* say('warning', 'T3 Code offers no models that Linear could use (T3_LINEAR_MODELS=' + mode + ').')
    else yield* say('ok', 'Linear would be offered ' + String(count) + ' model entries (T3_LINEAR_MODELS=' + mode + ').')
    return signedIn.projects
  },
)

/**
 * Tells whether a file system failure means the file does not exist.
 *
 * @param error - The failure.
 * @returns True for a missing file.
 */
function isNotFound(error: PlatformError): boolean {
  return error._tag === 'SystemError' && error.reason === 'NotFound'
}

/**
 * Reads the settings file's text. A missing file gives none; any other
 * failure stops setup.
 *
 * @param path - The settings file.
 * @returns An effect that gives the text, or none.
 */
function readSettingsText(path: string): Effect.Effect<Option.Option<string>, SetupStopped, FileSystem.FileSystem> {
  return Effect.gen(
    /**
     * Reads the file, treating a missing one as no text.
     *
     * @returns The text, or none.
     */
    function* () {
      const fs = yield* FileSystem.FileSystem
      const read = yield* Effect.either(fs.readFileString(path))
      if (Either.isRight(read)) return Option.some(read.right)
      if (isNotFound(read.left)) return Option.none()
      return yield* new SetupStopped({ message: path + ' could not be read: ' + read.left.message })
    },
  )
}

/**
 * Parses the settings file's text, stopping setup when it cannot be changed safely.
 *
 * @param path - The settings file, for the message.
 * @param text - The file's text, or none when it does not exist.
 * @returns An effect that gives the settings, or undefined when there is no file.
 */
function settingsFrom(path: string, text: Option.Option<string>): Effect.Effect<JsonObject | undefined, SetupStopped> {
  if (Option.isNone(text)) return Effect.succeed(undefined)
  const parsed = parseSettings(text.value)
  if (Either.isRight(parsed)) return Effect.succeed(parsed.right)
  return Effect.fail(new SetupStopped({ message: path + ' ' + parsed.left + '. Fix the file, or move it away, then run setup again.' }))
}

/**
 * Writes the new settings safely: a backup of the text the plan was made
 * from beside the file first, then the new text to a temporary file beside
 * the real file (a link is followed, so the link stays a link), given the old
 * file's permissions, and renamed over it in one step. Just before each
 * rename the file is read again; if another program changed it since setup
 * read it, nothing is replaced, the backup and the temporary file are
 * removed, and the write fails with SettingsChanged. A rename the system
 * refuses for a moment, as Windows does while another program has the file
 * open, is tried again a few times, each time after that check.
 *
 * @param path - The settings file.
 * @param original - The text the plan was made from, or none when there was no file.
 * @param text - The new text.
 * @returns An effect that gives the backup's path, or none when there was no file.
 */
function writeSettings(path: string, original: Option.Option<string>, text: string): Effect.Effect<Option.Option<string>, SetupStopped | SettingsChanged, FileSystem.FileSystem> {
  return Effect.gen(
    /**
     * Backs up, writes the temporary file and renames it into place.
     *
     * @returns The backup's path, or none.
     */
    function* () {
      const fs = yield* FileSystem.FileSystem
      const now = yield* Clock.currentTimeMillis
      let mode = NEW_FILE_MODE
      let target = path
      let backup = Option.none<string>()
      if (Option.isSome(original)) {
        target = yield* fs.realPath(path)
        mode = (yield* fs.stat(target)).mode & 0o777
      } else yield* fs.makeDirectory(dirname(path), { recursive: true })
      const temporary = join(dirname(target), '.' + basename(target) + '.setup-' + String(now) + '.tmp')
      /**
       * Writes a file with exactly the given permissions.
       *
       * @param file - The file to write.
       * @param contents - Its text.
       * @returns An effect that writes it.
       */
      const writeWithMode = (file: string, contents: string) => Effect.zipRight(
        fs.writeFileString(file, contents, { mode }),
        // The mode given at creation is narrowed by the umask; set it exactly.
        process.platform === 'win32' ? Effect.void : fs.chmod(file, mode),
      )
      const unchanged = Effect.flatMap(
        readSettingsText(path),
        /**
         * Fails when the file is no longer the one the plan was made from.
         *
         * @param latest - The file's text now, or none.
         * @returns An effect that fails with SettingsChanged on a difference.
         */
        (latest) => Option.getOrUndefined(latest) === Option.getOrUndefined(original) ? Effect.void : Effect.fail(new SettingsChanged()),
      )
      const replace = Effect.gen(
        /**
         * Backs up the planned text, writes the temporary file and moves it over the old file.
         *
         * @returns Nothing.
         */
        function* () {
          if (Option.isSome(original)) {
            const copy = backupPath(path, now)
            yield* writeWithMode(copy, original.value)
            backup = Option.some(copy)
          }
          yield* writeWithMode(temporary, text)
          yield* Effect.retry(Effect.zipRight(unchanged, fs.rename(temporary, target)), {
            schedule: Schedule.intersect(Schedule.spaced('100 millis'), Schedule.recurs(4)),
            /**
             * Tries again only when the rename failed, never when the file changed.
             *
             * @param error - The failure.
             * @returns True when the rename should be tried again.
             */
            while: (error) => error._tag !== 'SettingsChanged' && error._tag !== 'SetupStopped',
          })
        },
      )
      yield* Effect.tapError(
        replace,
        /**
         * Leaves no temporary file or backup behind when the file was not replaced.
         *
         * @returns An effect that removes them, ignoring a failure.
         */
        () => Effect.ignore(Effect.zipRight(fs.remove(temporary), Option.isSome(backup) ? fs.remove(backup.value) : Effect.void)),
      )
      return backup
    },
  ).pipe(Effect.mapError(
    /**
     * Reports why the file could not be written, and passes a change by another program on.
     *
     * @param error - The failure.
     * @returns The stop, or the SettingsChanged as it is.
     */
    (error) => error._tag === 'SettingsChanged' || error._tag === 'SetupStopped' ? error : new SetupStopped({ message: 'Setup could not write ' + path + ': ' + error.message }),
  ))
}

/**
 * Asks the one yes or no question, unless `--yes` answered it. Without a
 * terminal there is no one to ask, so setup stops and says to use `--yes`.
 *
 * @param options - How setup was asked to run.
 * @returns An effect that gives true when the changes may be made.
 */
function approve(options: SetupOptions): Effect.Effect<boolean, SetupStopped, Terminal.Terminal> {
  if (options.yes) return Effect.succeed(true)
  if (!options.interactive) {
    return Effect.fail(new SetupStopped({ message: 'Setup asks before it changes anything, and this is not a terminal where it can ask. Run it again with --yes to make these changes.' }))
  }
  return Prompt.confirm({ message: 'Make these changes?', initial: false }).pipe(Effect.catchTag(
    'QuitException',
    /**
     * Treats Ctrl+C at the question as no.
     *
     * @returns No.
     */
    () => Effect.succeed(false),
  ))
}

/** One change to the settings file, planned from its current contents. */
interface Change {
  /** The plan, shown before the question. */
  readonly plan: ReadonlyArray<string>
  /** The new settings. */
  readonly next: JsonObject
  /** Prints what was done, given the backup's path; runs after the write. */
  readonly done: (backup: Option.Option<string>) => Effect.Effect<void>
}

/**
 * Plans, asks and writes one change to the settings file. The file is read
 * again just before it is replaced; if it changed meanwhile, setup starts
 * over once with the new contents, and gives up if it changes again.
 *
 * @param options - How setup was asked to run.
 * @param plan - Plans the change from the current settings, or gives the line to print when there is nothing to do.
 * @returns An effect that gives the exit code.
 */
function changeSettings(
  options: SetupOptions,
  plan: (settings: JsonObject | undefined, path: string, exists: boolean) => Either.Either<Change, Effect.Effect<void>>,
): Effect.Effect<number, SetupStopped, FileSystem.FileSystem | Terminal.Terminal> {
  return Effect.gen(
    /**
     * Runs at most two rounds of read, plan, ask and check.
     *
     * @returns The exit code.
     */
    function* () {
      const path = yield* workerSettingsPath
      for (let round = 1; ; round += 1) {
        const text = yield* readSettingsText(path)
        const settings = yield* settingsFrom(path, text)
        const planned = plan(settings, path, Option.isSome(text))
        if (Either.isLeft(planned)) {
          yield* planned.left
          return 0
        }
        yield* Console.log('')
        yield* print(planned.right.plan)
        if (Option.isSome(text) && settings !== undefined && rewriteChangesMore(text.value, settings)) {
          yield* say('warning', 'Writing the file back changes more than its spacing: keys made only of digits move to the front of their object, a key given twice keeps only its last value, or numbers and escaped characters are written plainly. Check the plan against the file before you say yes.')
        }
        yield* Console.log('')
        if (options.dryRun) {
          yield* say('info', 'This was a dry run, so nothing was changed. Run setup without --dry-run to make these changes.')
          return 0
        }
        if (!(yield* approve(options))) {
          yield* say('info', 'Nothing was changed.')
          return 1
        }
        const backup = yield* writeSettings(path, text, renderSettings(planned.right.next)).pipe(Effect.catchTag(
          'SettingsChanged',
          /**
           * Marks a change by another program, so setup plans again.
           *
           * @returns Undefined in place of the backup.
           */
          () => Effect.succeed(undefined),
        ))
        if (backup === undefined) {
          if (round > 1) {
            return yield* new SetupStopped({ message: path + ' changed again while setup was waiting, so setup gave up. Run it again when nothing else is changing the file.' })
          }
          yield* say('info', path + ' changed while setup was waiting, so setup starts over with its new contents.')
          continue
        }
        yield* planned.right.done(backup)
        return 0
      }
    },
  )
}

/**
 * Prints the backup line after a write.
 *
 * @param path - The settings file.
 * @param backup - The backup's path, or none when there was no file.
 * @returns An effect that prints the line.
 */
function sayBackup(path: string, backup: Option.Option<string>): Effect.Effect<void> {
  return Option.isSome(backup)
    ? say('info', 'The old file is saved as ' + backup.value + '.')
    : say('info', 'There was no file before, so there is no backup. ' + path + ' holds only the settings setup wrote.')
}

/**
 * Prints how to undo a write.
 *
 * @param path - The settings file.
 * @param backup - The backup's path, or none when there was no file.
 * @returns A sentence saying how to restore the file as it was.
 */
function undoLine(path: string, backup: Option.Option<string>): string {
  return Option.isSome(backup) ? 'To undo, copy ' + backup.value + ' over ' + path + '.' : 'To undo, delete ' + path + '.'
}

/**
 * Prints what a setup write changed and what to do next.
 *
 * @param plan - The plan that was written.
 * @param path - The settings file.
 * @param backup - The backup's path, or none when there was no file.
 * @returns An effect that prints the lines.
 */
function setupDone(plan: SetupPlan, path: string, backup: Option.Option<string>): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Prints the changes, the backup and the next steps.
     *
     * @returns Nothing.
     */
    function* () {
      yield* say('ok', 'Changed ' + path + ':')
      if (!plan.replaces) yield* Console.log('          added the target ' + plan.name)
      else if (plan.targetChanges.length > 0) yield* Console.log('          replaced the target ' + plan.name)
      if (plan.checkoutsToAdd.length > 0) yield* Console.log('          added ' + String(plan.checkoutsToAdd.length) + ' folders to vcs.knownCheckouts')
      if (plan.checkoutsLeftOut.length > 0) yield* say('warning', String(plan.checkoutsLeftOut.length) + ' T3 project folders did not fit in vcs.knownCheckouts; the plan above lists them.')
      yield* sayBackup(path, backup)
      yield* say('info', 'The worker applies the change without a restart.')
      yield* print([
        '',
        'Next steps:',
        '  1. In Linear, start an agent session and pick the ' + plan.name + ' agent and a model.',
        '  2. ' + (plan.name === 't3'
          ? 'Run `t3-linear-worker doctor` to check the setup.'
          : 'Run `t3-linear-worker doctor` to check T3 Code. It checks only a target named t3, so it does not check ' + plan.name + '.'),
        '  3. ' + undoLine(path, backup),
      ])
    },
  )
}

/**
 * Plans adding the target and the missing known checkouts to the current settings.
 *
 * @param input - The target and T3's project folders.
 * @param settings - The current settings, or undefined when there is no file.
 * @param path - The settings file.
 * @param exists - Whether the file exists.
 * @returns The change, or the line to print when everything is already set up.
 */
function planAdd(input: SetupInput, settings: JsonObject | undefined, path: string, exists: boolean): Either.Either<Change, Effect.Effect<void>> {
  const plan = planSetup(settings, input)
  if (exists && isSetUp(plan) && plan.checkoutsLeftOut.length === 0) {
    return Either.left(say('ok', 'The worker settings are already set up: the target ' + plan.name + ' matches and every T3 project folder is in vcs.knownCheckouts. Nothing to change.'))
  }
  if (exists && isSetUp(plan)) {
    return Either.left(Effect.zipRight(
      say('warning', 'The target ' + plan.name + ' matches, but vcs.knownCheckouts is full. Nothing to change.'),
      print(leftOutLines(plan.checkoutsLeftOut)),
    ))
  }
  return Either.right({
    plan: describeSetup(plan, path, exists),
    next: applySetup(settings, plan),
    done: setupDone.bind(undefined, plan, path),
  })
}

/**
 * Sets up the worker for T3: checks T3, shows T3's cleanup warning, then
 * writes the target and the missing known checkouts after asking.
 *
 * @param options - How setup was asked to run.
 * @returns An effect that gives the exit code.
 */
function addTarget(options: SetupOptions): Effect.Effect<number, SetupStopped, T3Client | FileSystem.FileSystem | Terminal.Terminal> {
  return Effect.gen(
    /**
     * Checks T3, warns, then plans and writes the change.
     *
     * @returns The exit code.
     */
    function* () {
      const projects = yield* checkT3
      yield* print(yield* cleanupReport(projects))
      yield* say('info', 'Setup never changes T3 Code\'s settings.')
      const entry = yield* Effect.mapError(thisProgramTarget, stop)
      const home = yield* homeDirectory
      const folders: Array<string> = []
      for (const project of projects) folders.push(project.workspaceRoot)
      const split = yield* gitFolders(folders)
      if (split.others.length > 0) {
        yield* say('info', 'These T3 project folders are not Git checkouts, so setup leaves them out of vcs.knownCheckouts:')
        for (const folder of split.others) yield* Console.log('          ' + folder)
      }
      const input: SetupInput = { name: options.name, entry, projectFolders: split.checkouts, home, platform: process.platform }
      return yield* changeSettings(options, planAdd.bind(undefined, input))
    },
  )
}

/**
 * Prints what a removal changed and how to undo it.
 *
 * @param name - The target that was removed.
 * @param path - The settings file.
 * @param backup - The backup's path.
 * @returns An effect that prints the lines.
 */
function removeDone(name: string, path: string, backup: Option.Option<string>): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Prints the change, the backup and the way back.
     *
     * @returns Nothing.
     */
    function* () {
      yield* say('ok', 'Removed the target ' + name + ' from ' + path + '. vcs.knownCheckouts was left as it is.')
      yield* sayBackup(path, backup)
      yield* Console.log(undoLine(path, backup))
    },
  )
}

/**
 * Plans removing the target from the current settings.
 *
 * @param name - The target to remove.
 * @param settings - The current settings, or undefined when there is no file.
 * @param path - The settings file.
 * @returns The change, or the line to print when there is no such target.
 */
function planRemove(name: string, settings: JsonObject | undefined, path: string): Either.Either<Change, Effect.Effect<void>> {
  const previous = existingTarget(settings, name)
  if (settings === undefined || previous === undefined) {
    return Either.left(say('ok', 'The worker settings have no target ' + name + ', so there is nothing to remove.'))
  }
  return Either.right({
    plan: describeRemoval(name, previous, path),
    next: applyRemoval(settings, name),
    done: removeDone.bind(undefined, name, path),
  })
}

/**
 * Removes the target from the worker's settings after asking. It needs no T3
 * and leaves `vcs.knownCheckouts` alone.
 *
 * @param options - How setup was asked to run.
 * @returns An effect that gives the exit code.
 */
function removeTarget(options: SetupOptions): Effect.Effect<number, SetupStopped, FileSystem.FileSystem | Terminal.Terminal> {
  return changeSettings(options, planRemove.bind(undefined, options.name))
}

/**
 * Runs `setup`: adds the target and the missing known checkouts to the
 * worker's settings, or removes the target with `remove`. It prints the plan,
 * asks once unless `yes` is set, and changes nothing on a dry run. A stop is
 * printed as a FAIL line. T3's own settings are never changed.
 *
 * @example
 * ```ts
 * import { NodeContext, NodeHttpClient } from '@effect/platform-node'
 * import { Effect, Layer } from 'effect'
 * import { runSetup } from './setup.js'
 * import { T3Client } from './t3-client.js'
 *
 * const services = T3Client.layer.pipe(Layer.provideMerge(Layer.merge(NodeContext.layer, NodeHttpClient.layer)))
 * const code = Effect.runPromise(runSetup({ name: 't3', yes: false, dryRun: true, remove: false, interactive: false }).pipe(Effect.provide(services)))
 * ```
 * @param options - How setup was asked to run.
 * @returns An effect that gives the exit code: 0 when setup finished or had nothing to do, 1 when it changed nothing because of a problem or a no.
 */
export function runSetup(options: SetupOptions): Effect.Effect<number, never, T3Client | FileSystem.FileSystem | Terminal.Terminal> {
  return Effect.gen(
    /**
     * Checks the name, then adds or removes the target.
     *
     * @returns The exit code.
     */
    function* () {
      const problem = targetNameProblem(options.name)
      if (problem !== undefined) return yield* new SetupStopped({ message: problem })
      return yield* (options.remove ? removeTarget(options) : addTarget(options))
    },
  ).pipe(Effect.catchTag(
    'SetupStopped',
    /**
     * Prints why setup stopped and that the settings file was not changed.
     *
     * @param stopped - The stop.
     * @returns The exit code 1.
     */
    (stopped) => Effect.as(Effect.zipRight(say('fail', stopped.message), say('info', 'The worker\'s settings file was not changed.')), 1),
  ))
}

/**
 * The `setup` command: `--name`, `--yes`, `--dry-run` and `--remove`. It asks
 * only when both standard input and standard output are a terminal.
 *
 * @example
 * ```ts
 * import { Command } from '@effect/cli'
 * import { setupCommand } from './setup.js'
 *
 * const root = Command.make('t3-linear-worker').pipe(Command.withSubcommands([setupCommand]))
 * ```
 */
export const setupCommand = Command.make(
  'setup',
  {
    name: Options.text('name').pipe(Options.withDefault('t3'), Options.withDescription('The target name in the worker settings: letters, digits, - and _.')),
    yes: Options.boolean('yes').pipe(Options.withAlias('y'), Options.withDescription('Make the changes without asking.')),
    dryRun: Options.boolean('dry-run').pipe(Options.withDescription('Print the plan and change nothing.')),
    remove: Options.boolean('remove').pipe(Options.withDescription('Remove the target instead; vcs.knownCheckouts is left alone.')),
  },
  /**
   * Works out whether it can ask, runs setup and sets the exit code.
   *
   * @param options - The parsed options.
   * @returns The command's effect.
   */
  (options) => Effect.gen(
    /**
     * Runs setup and records a non-zero exit code without cutting the output short.
     *
     * @returns Nothing.
     */
    function* () {
      const terminal = yield* Terminal.Terminal
      const interactive = (yield* terminal.isTTY) && process.stdin.isTTY === true
      const code = yield* runSetup({ ...options, interactive })
      if (code !== 0) {
        yield* Effect.sync(
          /**
           * Marks the run as failed.
           *
           * @returns Nothing.
           */
          () => {
            process.exitCode = code
          },
        )
      }
    },
  ),
).pipe(Command.withDescription('Add the t3 target and T3\'s project folders to the worker settings, after showing the plan and asking. Never changes T3\'s settings.'))
