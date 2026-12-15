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

/**
 * This program's version, reported to the worker on `initialize` and by the
 * CLI. Kept in step with `package.json` by hand.
 *
 * @example
 * ```ts
 * import { VERSION } from './version.js'
 *
 * VERSION // => '0.0.0'
 * ```
 */
export const VERSION = '0.0.0'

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
