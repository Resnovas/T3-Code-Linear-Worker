/**
 * @file src/t3-binary.ts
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

import { Command, FileSystem } from '@effect/platform'
import type { CommandExecutor } from '@effect/platform/CommandExecutor'
import { Duration, Effect, Either, Option, Schedule, Stream } from 'effect'
import { join } from 'node:path'
import { homeDirectory, searchPath, t3BinaryOverride, t3HomeDirectory } from './environment.js'
import { T3BinaryNotFound, T3CommandFailed } from './errors.js'

/**
 * Where to look for the `t3` command, before the names are tried in each folder.
 *
 * @example
 * ```ts
 * import type { BinarySearch } from './t3-binary.js'
 *
 * const search: BinarySearch = { override: undefined, t3Home: '/home/a/.t3', home: '/home/a', pathFolders: ['/usr/bin'] }
 * ```
 */
export interface BinarySearch {
  /** The path from `T3_LINEAR_T3_BIN`, tried first. */
  readonly override: string | undefined
  /** T3's home folder, whose `bin` folder is tried second. */
  readonly t3Home: string
  /** The user's home folder, whose `.local/bin` is tried third. */
  readonly home: string
  /** The folders on `PATH`, tried last, in order. */
  readonly pathFolders: ReadonlyArray<string>
}

/**
 * The file names tried in each folder: on Windows only names it can start,
 * `t3.exe`, then the `t3.cmd` and `t3.bat` launchers; `t3` elsewhere.
 *
 * @param platform - The operating system, as `process.platform` names it.
 * @returns The names, in the order they are tried.
 */
function commandNames(platform: NodeJS.Platform): ReadonlyArray<string> {
  return platform === 'win32' ? ['t3.exe', 't3.cmd', 't3.bat'] : ['t3']
}

/**
 * The message for a `t3` command that was not found. On Windows it also names
 * the files looked for, because a `t3` without one of those extensions, or a
 * PowerShell `t3.ps1`, is not one this program can start.
 *
 * @example
 * ```ts
 * import { notFoundMessage } from './t3-binary.js'
 *
 * notFoundMessage('linux', ['/h/.t3/bin']) // => 'The t3 command was not found in /h/.t3/bin or on PATH; set T3_LINEAR_T3_BIN to its full path.'
 * ```
 * @param platform - The operating system, as `process.platform` names it.
 * @param searched - The override, if any, and the folders searched before `PATH`.
 * @returns The message shown to the user.
 */
export function notFoundMessage(platform: NodeJS.Platform, searched: ReadonlyArray<string>): string {
  const names = platform === 'win32' ? ' (looked for t3.exe, t3.cmd and t3.bat)' : ''
  return 'The t3 command was not found in ' + searched.join(', ') + ' or on PATH' + names + '; set T3_LINEAR_T3_BIN to its full path.'
}

/**
 * Lists every path to try for the `t3` command, in the order this program
 * tries them: `T3_LINEAR_T3_BIN`, `<T3 home>/bin`, `~/.local/bin`, then `PATH`.
 * On Windows each folder is tried for `t3.exe`, `t3.cmd` and `t3.bat`.
 *
 * @example
 * ```ts
 * import { candidatePaths } from './t3-binary.js'
 *
 * candidatePaths('linux', { override: undefined, t3Home: '/h/.t3', home: '/h', pathFolders: ['/usr/bin'] })
 * // => ['/h/.t3/bin/t3', '/h/.local/bin/t3', '/usr/bin/t3']
 * ```
 * @param platform - The operating system, as `process.platform` names it.
 * @param search - The places to look.
 * @returns The candidate paths, without duplicates.
 */
export function candidatePaths(platform: NodeJS.Platform, search: BinarySearch): ReadonlyArray<string> {
  const names = commandNames(platform)
  const folders = [join(search.t3Home, 'bin'), join(search.home, '.local', 'bin'), ...search.pathFolders]
  const paths = search.override === undefined ? [] : [search.override]
  for (const folder of folders) {
    for (const name of names) paths.push(join(folder, name))
  }
  return [...new Set(paths)]
}

/**
 * Finds the `t3` command, trying each candidate path in order and taking the
 * first regular file.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { findT3Binary } from './t3-binary.js'
 *
 * const bin = Effect.runPromise(findT3Binary.pipe(Effect.provide(NodeContext.layer)))
 * ```
 */
export const findT3Binary: Effect.Effect<string, T3BinaryNotFound, FileSystem.FileSystem> = Effect.gen(
  /**
   * Builds the search from the environment and checks each path.
   *
   * @returns The first path that is a file.
   */
  function* () {
    const fs = yield* FileSystem.FileSystem
    const search: BinarySearch = {
      override: Option.getOrUndefined(yield* t3BinaryOverride),
      t3Home: yield* t3HomeDirectory,
      home: yield* homeDirectory,
      pathFolders: yield* searchPath,
    }
    const paths = candidatePaths(process.platform, search)
    for (const path of paths) {
      const info = yield* Effect.option(fs.stat(path))
      if (Option.isSome(info) && info.value.type === 'File') return path
    }
    const searched = search.override === undefined ? [] : [search.override]
    searched.push(join(search.t3Home, 'bin'), join(search.home, '.local', 'bin'))
    return yield* new T3BinaryNotFound({
      searched,
      message: notFoundMessage(process.platform, searched),
    })
  },
)

/**
 * How to start the `t3` command on one platform.
 *
 * @example
 * ```ts
 * import type { Invocation } from './t3-binary.js'
 *
 * const invocation: Invocation = { command: '/h/.t3/bin/t3', args: ['--version'], shell: false }
 * ```
 */
export interface Invocation {
  /** The program to start, or the whole quoted command line when `shell` is true. */
  readonly command: string
  /** Its arguments; empty when `shell` is true, because they are already in the command line. */
  readonly args: ReadonlyArray<string>
  /** Whether Node starts it through the command interpreter. */
  readonly shell: boolean
}

/**
 * Characters the Windows command interpreter acts on even inside double
 * quotes: `%` expands variables, a quote ends the quoting, and a line break or
 * NUL ends the command.
 */
const UNSAFE_FOR_CMD = /["%\r\n\0]/

/**
 * Tells whether the command interpreter would act on part of a word even
 * inside double quotes.
 *
 * @param word - One word of the command line.
 * @returns True when the word holds `%`, a quote, a line break or NUL.
 */
function unsafeForCmd(word: string): boolean {
  return UNSAFE_FOR_CMD.test(word)
}

/**
 * Wraps one word in double quotes, inside which the command interpreter takes
 * spaces and `&`, `|`, `<`, `>`, `^`, `(` and `)` literally.
 *
 * @param word - A word that {@link unsafeForCmd} accepted.
 * @returns The quoted word.
 */
function quoteForCmd(word: string): string {
  return '"' + word + '"'
}

/**
 * Decides how to start `t3` with fixed arguments. A Windows `.cmd` or `.bat`
 * file cannot be started directly (Node refuses since CVE-2024-27980), so it
 * runs through the command interpreter: every word is double-quoted and the
 * words are joined into one command line, which Node passes to
 * `%ComSpec% /d /s /c`. Only this program's fixed arguments and the found `t3`
 * path go into that line, and a word holding a character the interpreter
 * would still act on inside quotes is refused rather than altered. Passing
 * one command line rather than arguments also keeps Node 24 from printing its
 * DEP0190 warning, which it gives for arguments combined with a shell.
 * Anything else, a `.exe` or any file on Linux and macOS, is started directly
 * without a shell.
 *
 * @example
 * ```ts
 * import { buildInvocation } from './t3-binary.js'
 *
 * buildInvocation('win32', 'C:\\t3\\t3.cmd', ['auth']) // => Either.right({ command: '"C:\\t3\\t3.cmd" "auth"', args: [], shell: true })
 * ```
 * @param platform - The operating system, as `process.platform` names it.
 * @param binary - The path of the `t3` command.
 * @param args - The fixed arguments.
 * @returns The program, arguments and shell flag to start it with, or why it cannot be started safely.
 */
export function buildInvocation(platform: NodeJS.Platform, binary: string, args: ReadonlyArray<string>): Either.Either<Invocation, T3CommandFailed> {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(binary)) return Either.right({ command: binary, args, shell: false })
  const unsafeArgument = args.find(unsafeForCmd)
  if (unsafeArgument !== undefined) {
    return Either.left(new T3CommandFailed({
      message: 'Internal error: the argument ' + JSON.stringify(unsafeArgument) + ' for the t3 command cannot be passed safely through the Windows command interpreter, because it holds %, a quote or a line break.',
    }))
  }
  if (unsafeForCmd(binary)) {
    return Either.left(new T3CommandFailed({
      message: 'The t3 command at ' + binary + ' cannot be run safely through the Windows command interpreter, because its path holds %, a quote or a line break; set T3_LINEAR_T3_BIN to a path without them.',
    }))
  }
  return Either.right({ command: [binary, ...args].map(quoteForCmd).join(' '), args: [], shell: true })
}

/**
 * Copies the environment for the `t3` child process without the variables
 * that would make it act inside a T3 thread or desktop host scope.
 *
 * @example
 * ```ts
 * import { childEnvironment } from './t3-binary.js'
 *
 * childEnvironment({ PATH: '/usr/bin', T3CODE_THREAD_ID: 'x', T3CODE_DESKTOP_HOST_SCOPE: 'y' }) // => { PATH: '/usr/bin' }
 * ```
 * @param environment - The parent environment.
 * @returns The variables the child receives.
 */
export function childEnvironment(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(environment)) {
    if (value === undefined || name.startsWith('T3CODE_THREAD') || name === 'T3CODE_DESKTOP_HOST_SCOPE') continue
    result[name] = value
  }
  return result
}

const RUN_TIMEOUT = Duration.seconds(30)

/**
 * Starts the command once and reads its standard output, failing on a
 * non-zero exit. Standard error is drained and not kept.
 *
 * @param command - The prepared command.
 * @returns The text the command wrote to standard output.
 */
function runOnce(command: Command.Command): Effect.Effect<string, T3CommandFailed, CommandExecutor> {
  return Effect.scoped(Effect.gen(
    /**
     * Reads both output streams while waiting for the exit code.
     *
     * @returns The standard output text.
     */
    function* () {
      const process = yield* Command.start(command)
      const [stdout, , exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(process.stdout)), Stream.runDrain(process.stderr), process.exitCode],
        { concurrency: 'unbounded' },
      )
      if (exitCode !== 0) return yield* new T3CommandFailed({ message: 'The t3 command exited with code ' + String(exitCode) + '.' })
      return stdout
    },
  )).pipe(
    Effect.catchTag('SystemError', 'BadArgument',
      /**
       * Reports a command that could not be started.
       *
       * @param error - The platform failure.
       * @returns The failure shown to the user.
       */
      (error) => new T3CommandFailed({ message: 'The t3 command could not be started (' + error.message + ').' }),
    ),
    Effect.timeoutFail({
      duration: RUN_TIMEOUT,
      /**
       * Reports a command that did not finish in time.
       *
       * @returns The failure shown to the user.
       */
      onTimeout: () => new T3CommandFailed({ message: 'The t3 command did not finish within 30 seconds.' }),
    }),
  )
}

/**
 * Runs `t3` with fixed arguments and returns its standard output. A failed run
 * is retried once after a short random delay, because several worker sessions
 * can start at the same moment and `t3` may find its database busy.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { runT3 } from './t3-binary.js'
 *
 * const version = Effect.runPromise(runT3('/h/.t3/bin/t3', ['--version']).pipe(Effect.provide(NodeContext.layer)))
 * ```
 * @param binary - The path of the `t3` command.
 * @param args - The fixed arguments.
 * @returns The command's standard output.
 */
export function runT3(binary: string, args: ReadonlyArray<string>): Effect.Effect<string, T3CommandFailed, CommandExecutor> {
  return Effect.flatMap(buildInvocation(process.platform, binary, args),
    /**
     * Starts the prepared command, retrying a failed run once.
     *
     * @param invocation - How to start the command on this platform.
     * @returns The command's standard output.
     */
    (invocation) => {
      const command = Command.make(invocation.command, ...invocation.args).pipe(
        Command.runInShell(invocation.shell),
        Command.env(childEnvironment(process.env), { extendEnv: false }),
      )
      return runOnce(command).pipe(Effect.retry({ times: 1, schedule: Schedule.jittered(Schedule.spaced(Duration.millis(400))) }))
    })
}
