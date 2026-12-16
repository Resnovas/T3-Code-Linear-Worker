/**
 * @file scripts/check-package.mjs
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

// Checks the package as npm would publish it, on the platform it runs on.
//
//   node scripts/check-package.mjs
//
// Prepares release/ as the release does (scripts/prepare-release.mjs), packs
// it, checks what the package holds, installs the tarball into a
// temporary global prefix (never the machine's own), and runs the installed
// command the way a user would: `--version` must print the version in
// package.json, and `doctor --print-target` must name the installed program.
// CI runs it on Linux, macOS and Windows, so the command npm links on each is
// known to start. It reaches npm's registry for the dependencies.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { npm, runLinked } from './package-tools.mjs'

const root = resolve(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const windows = process.platform === 'win32'
const scratch = mkdtempSync(join(tmpdir(), 't3-linear-worker-package-'))
const failures = []

/** Records a failed check without stopping, so one run reports every problem. */
const check = (ok, message) => {
  if (!ok) failures.push(message)
}

try {
  execFileSync(process.execPath, [join(root, 'scripts', 'prepare-release.mjs')], { cwd: root, stdio: 'inherit' })
  const release = join(root, 'release')
  const published = JSON.parse(readFileSync(join(release, 'package.json'), 'utf8'))
  check(published.scripts === undefined, 'the published package.json has scripts, which npm would list as install scripts')
  check(published.devDependencies === undefined, 'the published package.json has devDependencies')

  const [packed] = JSON.parse(npm(['pack', '--json', '--pack-destination', scratch], release))
  const files = packed.files.map((file) => file.path)
  check(files.includes('dist/bin.js'), 'the package has no dist/bin.js')
  const unexpected = files.filter((path) => !path.startsWith('dist/') && !['package.json', 'README.md', 'LICENSE'].includes(path))
  check(unexpected.length === 0, `the package holds files it should not: ${unexpected.join(', ')}`)
  const notScripts = files.filter((path) => path.startsWith('dist/') && !path.endsWith('.js'))
  check(notScripts.length === 0, `the package holds files other than scripts under dist/: ${notScripts.join(', ')}`)

  const prefix = join(scratch, 'prefix')
  npm(['install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', join(scratch, packed.filename)], scratch)

  const packageFolder = windows
    ? join(prefix, 'node_modules', '@resnovas', 't3-code-linear-worker')
    : join(prefix, 'lib', 'node_modules', '@resnovas', 't3-code-linear-worker')

  // npm links a .cmd file in the prefix on Windows, and a script in bin/ elsewhere.
  const command = windows ? join(prefix, 't3-linear-worker.cmd') : join(prefix, 'bin', 't3-linear-worker')
  check(existsSync(command), `npm did not link the command at ${command}`)
  const home = join(scratch, 'home')
  const run = (args) => runLinked(command, args, { ...process.env, HOME: home, USERPROFILE: home, T3CODE_HOME: join(home, '.t3') })

  const version = run(['--version'])
  check(version.status === 0, `--version exited with ${version.status}: ${version.stderr}`)
  check(version.stdout.trim() === manifest.version, `--version printed ${JSON.stringify(version.stdout.trim())}, not ${manifest.version}`)

  const target = run(['doctor', '--print-target'])
  check(target.status === 0, `doctor --print-target exited with ${target.status}: ${target.stderr}`)
  if (target.status === 0) {
    const entry = JSON.parse(target.stdout).t3
    const installed = join(packageFolder, 'dist', 'bin.js')
    check(existsSync(entry.executable), `the target's executable does not exist: ${entry.executable}`)
    check(
      entry.args.length === 1 && realpathSync(entry.args[0]) === realpathSync(installed),
      `the target runs ${JSON.stringify(entry.args)}, not the installed ${installed}`,
    )
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`The package check failed:\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log(`The package ${manifest.name}@${manifest.version} installs and starts on ${process.platform}.`)
