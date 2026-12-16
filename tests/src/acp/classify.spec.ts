/**
 * @file tests/src/acp/classify.spec.ts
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
import { classifySessionNew, takesForms } from '../../../src/acp/classify.js'

const workbench = { cwd: '/synthetic', mcpServers: [{ type: 'http', name: 'linear_workbench', url: 'http://127.0.0.1:1/mcp', headers: [] }] }

describe('classifySessionNew', () => {
  it('treats a session/new carrying the linear_workbench server as a real session', () => {
    expect(classifySessionNew({ fs: { readTextFile: true } }, workbench)).toBe('session')
    expect(classifySessionNew({}, workbench)).toBe('session')
  })

  it('treats empty or missing client capabilities as the sign-in probe', () => {
    expect(classifySessionNew({}, { cwd: '/synthetic', mcpServers: [] })).toBe('sign-in-probe')
    expect(classifySessionNew(undefined, { cwd: '/synthetic', mcpServers: [] })).toBe('sign-in-probe')
    expect(classifySessionNew(null, {})).toBe('sign-in-probe')
  })

  it('treats any other session/new as model discovery', () => {
    expect(classifySessionNew({ fs: { readTextFile: false } }, { cwd: '/synthetic', mcpServers: [] })).toBe('model-discovery')
    expect(classifySessionNew({ terminal: false }, { mcpServers: [{ name: 'other' }, 'odd'] })).toBe('model-discovery')
    expect(classifySessionNew({ terminal: false }, null)).toBe('model-discovery')
  })
})

describe('takesForms', () => {
  it('is true only when the worker advertised form elicitation', () => {
    expect(takesForms({ elicitation: { form: {} } })).toBe(true)
    expect(takesForms({ elicitation: {} })).toBe(false)
    expect(takesForms({ elicitation: { form: true } })).toBe(false)
    expect(takesForms({})).toBe(false)
    expect(takesForms(undefined)).toBe(false)
  })
})
