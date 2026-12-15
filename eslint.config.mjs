/**
 * @file eslint.config.mjs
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

import { defineConfig } from 'eslint/config'
import tseslint from 'typescript-eslint'
import { contracts, funnel } from './tools/lint/funnel.mjs'

// The program's own TypeScript carries the house documentation contracts; tests
// and repository scripts carry the shared funnel checks.
const sources = ['src/**/*.ts']
const tooling = ['tests/**/*.ts', 'scripts/**/*.ts', 'ai-docs/src/**/*.ts', 'vitest.config.ts']

export default defineConfig(
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'node_modules/**',
      'tools/**',
      'graphify-out/**',
      '.agents/**',
      '.claude/**',
      '.codex/**',
      '.cursor/**',
      '.github/**',
      '**/*.mjs',
    ],
  },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  { ...funnel, files: tooling },
  { ...contracts, files: sources },
)
