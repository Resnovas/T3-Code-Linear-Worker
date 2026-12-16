/**
 * @file src/version.ts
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

import { readFileSync } from 'node:fs'

/**
 * Reads the package's version from the package.json above `dist/` (or
 * `src/`), which every install of the package has.
 *
 * @returns The `version` field, or `'unknown'` when it is not a string.
 */
const readVersion = (): string => {
  const manifest: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  return typeof manifest === 'object' && manifest !== null && 'version' in manifest && typeof manifest.version === 'string'
    ? manifest.version
    : 'unknown'
}

/**
 * This program's version, reported to the worker on `initialize` and by the
 * CLI. It is read from the package's own `package.json` when the program
 * starts, because a release writes the version there only: the release commit
 * that carries it is tagged, never merged, so the source keeps `0.0.0`.
 *
 * @example
 * ```ts
 * import { VERSION } from './version.js'
 *
 * VERSION // => '0.1.0' in the published 0.1.0, '0.0.0' in a checkout
 * ```
 */
export const VERSION: string = readVersion()

/**
 * The name this program gives T3 Code: the OAuth client it registers and the
 * MCP client it introduces itself as, so its sign-ins can be told apart.
 *
 * @example
 * ```ts
 * import { CLIENT_NAME } from './version.js'
 *
 * CLIENT_NAME // => 't3-code-linear-worker'
 * ```
 */
export const CLIENT_NAME = 't3-code-linear-worker'
