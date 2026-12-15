/**
 * @file tests/support/git.ts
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

import { Effect, type Scope } from 'effect'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Temporary git checkouts for the workspace tests: a main checkout with one
// commit, a linked worktree beside it, and a folder outside git. The user name
// and e-mail are set in the checkout only, and git runs without any GIT_
// variables a hook may have set.

/** The folders of a temporary checkout. Paths are as created, not real paths. */
export interface TempRepository {
  /** The main checkout. */
  readonly main: string
  /** A sub-folder of the main checkout. */
  readonly mainSub: string
  /** A linked worktree of the main checkout. */
  readonly worktree: string
  /** A sub-folder of the linked worktree. */
  readonly worktreeSub: string
  /** A folder that is not in git. */
  readonly plain: string
  /** Resolves a path the way the program does. */
  readonly real: (path: string) => string
}

/** The environment without git's own variables. */
const cleanEnvironment = (): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(process.env)) if (!name.startsWith('GIT_')) environment[name] = value
  return environment
}

/** Runs git in a folder. */
const git = (cwd: string, args: ReadonlyArray<string>): void => {
  execFileSync('git', args, { cwd, env: cleanEnvironment(), stdio: 'ignore' })
}

/** Makes a checkout with a linked worktree, removed when the scope closes. */
export const makeRepository = (): Effect.Effect<TempRepository, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const root = mkdtempSync(join(tmpdir(), 'linear-repo-'))
      const main = join(root, 'demo')
      const worktree = join(root, 'demo-wt')
      const plain = join(root, 'plain')
      mkdirSync(join(main, 'app'), { recursive: true })
      mkdirSync(plain)
      git(main, ['init', '-q'])
      git(main, ['config', 'user.name', 'Synthetic Tester'])
      git(main, ['config', 'user.email', 'tester@example.invalid'])
      git(main, ['config', 'commit.gpgsign', 'false'])
      git(main, ['commit', '-q', '--allow-empty', '--no-verify', '-m', 'Start'])
      git(main, ['worktree', 'add', '-q', '-b', 'synthetic-branch', worktree])
      mkdirSync(join(worktree, 'lib'))
      return {
        root,
        main,
        mainSub: join(main, 'app'),
        worktree,
        worktreeSub: join(worktree, 'lib'),
        plain,
        real: (path: string) => realpathSync.native(path),
      }
    }),
    ({ root }) => Effect.sync(() => rmSync(root, { recursive: true, force: true })),
  )
