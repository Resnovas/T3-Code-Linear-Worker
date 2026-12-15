/**
 * @file scripts/test-affected.ts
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

// Runs the tests that the staged changes can affect, for the pre-commit hook.
//
// The selection comes from the staged paths (`git diff --cached`), counting
// both sides of a rename and deleted files:
//
// - a change to the program (src/), the test support code, this script or
//   any build, test or dependency setting can affect every test, so every
//   test runs, with the coverage threshold;
// - a change to spec files alone runs those specs that still exist;
// - anything else (documentation, editor settings) selects no tests, and the
//   script says so rather than claiming a pass.
//
// Runs on Node's built-in TypeScript support: `node scripts/test-affected.ts`.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Paths whose change can affect any test. */
const AFFECTS_ALL: ReadonlyArray<RegExp> = [
  /^src\//,
  /^tests\/support\//,
  /^scripts\/test-affected\.ts$/,
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^tsconfig(?:\.[^/]+)?\.json$/,
  /^vitest\.config\.ts$/,
  /^\.nvmrc$/,
]

/** A spec file, which affects only itself. */
const SPEC = /^tests\/src\/.+\.spec\.ts$/

/**
 * Lists every staged path, with both the old and new path of a rename or copy.
 *
 * @returns The staged paths, relative to the repository root.
 */
function stagedPaths(): ReadonlyArray<string> {
  const output = execFileSync('git', ['diff', '--cached', '--name-status', '-M', '-z'], { cwd: root, encoding: 'utf8' })
  const fields = output.split('\0').filter((field) => field !== '')
  const paths: Array<string> = []
  for (let index = 0; index < fields.length;) {
    const status = fields[index] ?? ''
    // Renames and copies carry two paths; every other status carries one.
    const count = status.startsWith('R') || status.startsWith('C') ? 2 : 1
    paths.push(...fields.slice(index + 1, index + 1 + count))
    index += 1 + count
  }
  return paths
}

/**
 * Runs Vitest from the repository's own dependencies and passes on its exit code.
 *
 * @param args - The arguments after `vitest run`.
 * @returns The exit code Vitest finished with.
 */
function runVitest(args: ReadonlyArray<string>): number {
  const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs')
  const result = spawnSync(process.execPath, [vitest, 'run', ...args], { cwd: root, stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  return result.status ?? 1
}

const paths = stagedPaths()
if (paths.some((path) => AFFECTS_ALL.some((pattern) => pattern.test(path)))) {
  console.log('Staged changes affect every test; running all of them.')
  process.exitCode = runVitest(['--coverage'])
} else {
  const specs = [...new Set(paths.filter((path) => SPEC.test(path) && existsSync(join(root, path))))]
  if (specs.length > 0) {
    console.log('Staged changes affect ' + String(specs.length) + ' spec file(s): ' + specs.join(', '))
    process.exitCode = runVitest(specs)
  } else {
    console.log(paths.length === 0
      ? 'Nothing is staged, so no tests are selected.'
      : 'No staged path affects the tests, so no tests are selected (' + String(paths.length) + ' staged path(s) checked).')
  }
}
