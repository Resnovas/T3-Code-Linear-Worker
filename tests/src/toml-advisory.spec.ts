/**
 * @file tests/src/toml-advisory.spec.ts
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

import { describe, expect, it } from '@effect/vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// @effect/cli asks for toml ^4.3.0, which has high-severity advisories.
// pnpm-workspace.yaml overrides it to 5.0.1 for this checkout, but npm users
// of the published package get 4.x. @effect/cli parses TOML only for file
// options and config files (Options.fileParse, Options.fileSchema, the same
// on Args, and ConfigFile), so as long as this program uses none of them the
// vulnerable parser is never given any input. docs/releasing.md says so too.

const sources = (folder: string): Array<string> =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(folder, entry.name)) : entry.name.endsWith('.ts') ? [join(folder, entry.name)] : [],
  )

describe('toml advisory', () => {
  it('never lets @effect/cli parse a file, so its toml parser gets no input', () => {
    const root = join(import.meta.dirname, '..', '..', 'src')
    const reaching = sources(root).filter((path) => /\b(fileParse|fileSchema|ConfigFile)\b/.test(readFileSync(path, 'utf8')))
    expect(reaching).toStrictEqual([])
  })
})
