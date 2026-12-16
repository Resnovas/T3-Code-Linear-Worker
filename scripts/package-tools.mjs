/**
 * @file scripts/package-tools.mjs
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

// Helpers for check-package.mjs: running npm and an npm-linked command
// without a shell's word splitting, so paths with spaces stay whole.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const windows = process.platform === 'win32'

/**
 * Finds npm's own script beside the running Node.js, where Node.js installers
 * and actions/setup-node put it, so npm runs without a shell.
 *
 * @returns The path to npm-cli.js, or undefined when it is somewhere else.
 */
const npmCli = () => {
  const bin = dirname(process.execPath)
  const candidates = [
    process.env['npm_execpath'],
    join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  return candidates.find((path) => path !== undefined && path.endsWith('npm-cli.js') && existsSync(path))
}

/**
 * Runs npm with these arguments in `cwd` and gives its standard output. A
 * failure throws, with npm's own error output shown.
 *
 * @param {ReadonlyArray<string>} args npm's arguments.
 * @param {string} cwd The folder npm runs in.
 * @returns {string} What npm printed.
 */
export const npm = (args, cwd) => {
  const cli = npmCli()
  if (cli !== undefined) return execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  // Without npm-cli.js, npm is a .cmd file on Windows, which needs the shell.
  return execFileSync('npm', windows ? args.map((arg) => `"${arg}"`) : args, { cwd, encoding: 'utf8', shell: windows, stdio: ['ignore', 'pipe', 'inherit'] })
}

/**
 * Runs a command npm linked, as a user's shell would: the .cmd file through
 * cmd.exe on Windows, quoted so a path with spaces stays whole.
 *
 * @param {string} command The full path to the linked command.
 * @param {ReadonlyArray<string>} args Plain words, without quotes.
 * @param {NodeJS.ProcessEnv} env The environment.
 * @returns {{ status: number | null, stdout: string, stderr: string }} How it ended.
 */
export const runLinked = (command, args, env) => {
  const result = windows
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', `""${command}" ${args.join(' ')}"`], { encoding: 'utf8', env, windowsVerbatimArguments: true })
    : spawnSync(command, args, { encoding: 'utf8', env })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? String(result.error ?? '') }
}
