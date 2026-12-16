/**
 * @file scripts/prepare-release.mjs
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

// Writes the folder npm publishes, release/, from a checkout.
//
//   node scripts/prepare-release.mjs
//
// Builds the program into an emptied dist/, then copies dist/ (scripts only,
// no source maps), README.md and LICENSE into release/, with a package.json
// that keeps only what an installed package needs. The development scripts,
// above all `prepare`, stay behind: npm would otherwise list them as install
// scripts of the published package.
//
// The house release workflow runs it from the tag through the Nx target
// `release-package` (release.config.json, npm.bundleTargets) and publishes
// release/; the version is the one the release wrote to package.json.

import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const release = join(root, 'release')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/** The package.json keys an installed package needs, in the order npm shows them. */
const KEPT = ['name', 'version', 'description', 'keywords', 'homepage', 'bugs', 'license', 'author', 'repository', 'type', 'engines', 'bin', 'files', 'publishConfig', 'dependencies']

// A dist/ left from another branch's build must not reach the package.
rmSync(join(root, 'dist'), { recursive: true, force: true })
execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(root, 'tsconfig.build.json')], { cwd: root, stdio: 'inherit' })

rmSync(release, { recursive: true, force: true })
mkdirSync(release)
cpSync(join(root, 'dist'), join(release, 'dist'), { recursive: true, filter: (source) => !source.endsWith('.map') })
for (const file of ['README.md', 'LICENSE']) cpSync(join(root, file), join(release, file))

const published = Object.fromEntries(KEPT.filter((key) => manifest[key] !== undefined).map((key) => [key, manifest[key]]))
writeFileSync(join(release, 'package.json'), JSON.stringify(published, null, 2) + '\n')
console.log(`Prepared ${manifest.name}@${manifest.version} in release/.`)
