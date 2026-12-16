/**
 * @file src/workspace.ts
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

import { Command } from '@effect/platform'
import type { CommandExecutor } from '@effect/platform/CommandExecutor'
import { Duration, Effect, Option, Stream } from 'effect'
import { realpath } from 'node:fs/promises'
import { basename, dirname, posix, win32 } from 'node:path'
import { SessionFailed } from './errors.js'
import type { WorkspaceStrategy } from './threads.js'

/** The longest one git command may take. */
const GIT_LIMIT = Duration.seconds(10)

/**
 * Where a Linear session works: the folder the worker gave, the root of the
 * git worktree it is in, and the main checkout that worktree belongs to,
 * which is the folder a T3 project is matched on. Every path is a real path.
 *
 * @example
 * ```ts
 * import type { Workspace } from './workspace.js'
 *
 * const workspace: Workspace = { cwd: '/h/src/demo-wt/app', worktreeRoot: '/h/src/demo-wt', projectRoot: '/h/src/demo' }
 * ```
 */
export interface Workspace {
  /** The session's folder. */
  readonly cwd: string
  /** The root of the git worktree holding it; the folder itself when it is not in git. */
  readonly worktreeRoot: string
  /** The main checkout of the repository; the folder itself when it is not in git. */
  readonly projectRoot: string
}

/**
 * Compares two real paths the way the platform's file system does: without
 * regard to case on Windows and macOS, whose usual file systems ignore it,
 * and exactly elsewhere. A trailing separator does not count.
 *
 * @example
 * ```ts
 * import { samePath } from './workspace.js'
 *
 * samePath('C:\\Src\\Demo\\', 'c:\\src\\demo', 'win32') // => true
 * samePath('/src/Demo', '/src/demo', 'linux') // => false
 * ```
 * @param left - One path.
 * @param right - The other path.
 * @param platform - The operating system, as `process.platform` names it.
 * @returns True when both name the same folder.
 */
export function samePath(left: string, right: string, platform: NodeJS.Platform): boolean {
  const normalise = platform === 'win32' ? win32.normalize : posix.normalize
  const separators = platform === 'win32' ? /[\\/]+$/ : /\/+$/
  /**
   * Normalises one path for comparison.
   *
   * @param path - A path from either argument.
   * @returns The path without a trailing separator, in lower case where case does not count.
   */
  const comparable = (path: string): string => {
    const normal = normalise(path)
    const trimmed = normal.length > 1 && !/^[A-Za-z]:[\\/]$/.test(normal) ? normal.replace(separators, '') : normal
    return platform === 'win32' || platform === 'darwin' ? trimmed.toLowerCase() : trimmed
  }
  return comparable(left) === comparable(right)
}

/**
 * Decides where a new thread works: in the project's own folder when the
 * session's worktree is the main checkout, otherwise in that worktree, which
 * T3 requires to be one of the project's git worktrees.
 *
 * @example
 * ```ts
 * import { workspaceStrategy } from './workspace.js'
 *
 * workspaceStrategy({ cwd: '/h/demo', worktreeRoot: '/h/demo', projectRoot: '/h/demo' }, 'linux') // => { type: 'root' }
 * ```
 * @param workspace - The resolved workspace.
 * @param platform - The operating system, as `process.platform` names it.
 * @returns The strategy for `t3_thread_launch`.
 */
export function workspaceStrategy(workspace: Workspace, platform: NodeJS.Platform): WorkspaceStrategy {
  return samePath(workspace.worktreeRoot, workspace.projectRoot, platform) ? { type: 'root' } : { type: 'existing_worktree', worktreePath: workspace.worktreeRoot }
}

/**
 * The folder name a new T3 project is titled after.
 *
 * @example
 * ```ts
 * import { projectTitle } from './workspace.js'
 *
 * projectTitle('/h/src/demo') // => 'Linear: demo'
 * ```
 * @param projectRoot - The project folder.
 * @returns The title, `Linear: <folder name>`.
 */
export function projectTitle(projectRoot: string): string {
  const name = basename(projectRoot.replace(/[\\/]+$/, ''))
  return 'Linear: ' + (name === '' ? projectRoot : name)
}

/**
 * Resolves a path to its real path with the operating system's own call, so
 * case and symbolic links come out as T3, which uses the same call, sees them.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { realPath } from './workspace.js'
 *
 * const resolved = Effect.runPromise(Effect.option(realPath('.')))
 * ```
 * @param path - The folder, absolute or relative.
 * @returns The path with symbolic links resolved, in the case the file system stores.
 */
export function realPath(path: string): Effect.Effect<string, SessionFailed> {
  // effect-boundary: fs/promises realpath is the native call; the platform FileSystem uses the JavaScript one.
  return Effect.tryPromise({
    /**
     * Asks the operating system for the real path.
     *
     * @returns The real path, once resolved.
     */
    try: () => realpath(path),
    /**
     * Reports a folder that cannot be resolved.
     *
     * @returns The failure shown to the user.
     */
    catch: () => new SessionFailed({ message: 'The folder ' + path + ' could not be found.' }),
  })
}

/**
 * Copies the environment for git without its own `GIT_` variables, which a
 * git hook sets and which would point git at another repository.
 *
 * @param environment - The parent environment.
 * @returns The variables git receives.
 */
function gitEnvironment(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && !name.toUpperCase().startsWith('GIT_')) result[name] = value
  }
  return result
}

/**
 * Runs one git command in a folder, without a shell, and returns its first
 * line of output. A failure, a non-zero exit or no output gives nothing.
 *
 * @param cwd - The folder to run git in.
 * @param args - The git arguments.
 * @returns The first line of standard output, when git succeeded.
 */
function git(cwd: string, args: ReadonlyArray<string>): Effect.Effect<Option.Option<string>, never, CommandExecutor> {
  const command = Command.make('git', ...args).pipe(
    Command.workingDirectory(cwd),
    Command.env(gitEnvironment(process.env), { extendEnv: false }),
  )
  return Effect.scoped(Effect.gen(
    /**
     * Reads both output streams while waiting for the exit code.
     *
     * @returns The first output line, or nothing.
     */
    function* () {
      const running = yield* Command.start(command)
      const [stdout, , exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(running.stdout)), Stream.runDrain(running.stderr), running.exitCode],
        { concurrency: 'unbounded' },
      )
      const line = stdout.split(/\r?\n/)[0]?.trim() ?? ''
      return exitCode === 0 && line !== '' ? Option.some(line) : Option.none()
    },
  )).pipe(Effect.timeout(GIT_LIMIT), Effect.orElseSucceed(Option.none))
}

/**
 * Finds where a session works. The folder is resolved to its real path; git
 * then names the repository's common folder, whose parent is the main
 * checkout when it is a `.git` folder, and the root of the worktree. A folder
 * outside git is its own project and worktree.
 *
 * @example
 * ```ts
 * import { NodeContext } from '@effect/platform-node'
 * import { Effect } from 'effect'
 * import { resolveWorkspace } from './workspace.js'
 *
 * const workspace = Effect.runPromise(resolveWorkspace('.').pipe(Effect.provide(NodeContext.layer)))
 * ```
 * @param cwd - The folder the worker gave the session.
 * @returns The folder, its worktree root and its project root.
 */
export function resolveWorkspace(cwd: string): Effect.Effect<Workspace, SessionFailed, CommandExecutor> {
  return Effect.gen(
    /**
     * Resolves the folder, then asks git about it.
     *
     * @returns The workspace.
     */
    function* () {
      const folder = yield* realPath(cwd)
      const common = yield* git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
      if (Option.isNone(common)) return { cwd: folder, worktreeRoot: folder, projectRoot: folder }
      const topLevel = yield* git(folder, ['rev-parse', '--show-toplevel'])
      const worktreeRoot = Option.isSome(topLevel) ? yield* realPath(topLevel.value) : folder
      const commonDir = common.value.replace(/[\\/]+$/, '')
      const projectRoot = basename(commonDir) === '.git' ? yield* realPath(dirname(commonDir)) : worktreeRoot
      return { cwd: folder, worktreeRoot, projectRoot }
    },
  )
}
