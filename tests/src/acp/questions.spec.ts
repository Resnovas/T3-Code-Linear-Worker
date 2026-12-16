/**
 * @file tests/src/acp/questions.spec.ts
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
import { answersFrom, elicitationFor, splitChoices } from '../../../src/acp/questions.js'
import type { Question } from '../../../src/threads.js'

// T3's questions as forms the worker shows, and the worker's answers as the
// values T3 expects. Every question is synthetic.

const choice: Question = { id: 'q1', header: 'Database', question: 'Which database?', options: [{ label: 'Postgres', value: 'postgres' }, { label: 'SQLite' }, { label: 'SQLite' }] }
const many: Question = { id: 'q2', question: 'Which checks?', options: [{ label: 'Lint', value: 'lint', description: 'Style' }, { label: 'Test', value: 'test' }], multiSelect: true }
const custom: Question = { id: 'q3', header: '  ', question: 'Which name?', options: [{ label: 'demo' }], allowCustomAnswer: true }
const open: Question = { id: 'q4', question: 'Anything else?', options: [], required: false }

describe('elicitationFor', () => {
  it('asks a single choice with oneOf, and lists described choices in the description', () => {
    const form = elicitationFor([choice, { ...many, id: 'q5', multiSelect: false }])
    expect(form?.message).toBe('T3 Code has a question for this session.')
    expect(form?.requestedSchema.properties['q1']).toStrictEqual({
      type: 'string',
      title: 'Database',
      description: 'Which database?',
      oneOf: [{ const: 'postgres', title: 'Postgres' }, { const: 'SQLite', title: 'SQLite' }],
    })
    expect(form?.requestedSchema.properties['q5']?.description).toBe('Which checks?\n\n- Lint: Style\n- Test')
    expect(form?.requestedSchema.required).toStrictEqual(['q1', 'q5'])
  })

  it('asks several choices, a custom answer and an open question as free text, and leaves optional ones out of required', () => {
    const form = elicitationFor([many, custom, open])
    expect(form?.requestedSchema.properties['q2']).toStrictEqual({ type: 'string', description: 'Which checks?\n\n- Lint: Style\n- Test\n\nGive one or more of these, separated by commas.' })
    expect(form?.requestedSchema.properties['q3']).toStrictEqual({ type: 'string', description: 'Which name?\n\n- demo\n\nGive one of these, or an answer of your own.' })
    expect(form?.requestedSchema.properties['q4']).toStrictEqual({ type: 'string', description: 'Anything else?' })
    expect(form?.requestedSchema.required).toStrictEqual(['q2', 'q3'])
  })

  it('falls back to free text past the worker\'s limits, clips long text, and asks nothing for no questions', () => {
    const options = Array.from({ length: 101 }, (_, index) => ({ label: 'Option ' + String(index) }))
    expect(elicitationFor([{ id: 'q1', question: 'Pick.', options }])?.requestedSchema.properties['q1']?.oneOf).toBeUndefined()
    expect(elicitationFor([{ id: 'q1', question: 'Pick.', options: [{ label: 'Long', value: 'v'.repeat(257) }] }])?.requestedSchema.properties['q1']?.oneOf).toBeUndefined()
    const clipped = elicitationFor([{ id: 'q1', question: 'x'.repeat(2000), options: [] }])?.requestedSchema.properties['q1']?.description ?? ''
    expect(clipped).toHaveLength(1024)
    expect(clipped.endsWith('...')).toBe(true)
    expect(elicitationFor([])).toBeUndefined()
  })
})

describe('splitChoices', () => {
  it('splits on commas, semicolons and new lines and drops empty parts', () => {
    expect(splitChoices(' lint, test;\nbuild ,, ')).toStrictEqual(['lint', 'test', 'build'])
  })
})

describe('answersFrom', () => {
  it('maps labels and values to T3 values, keeps free text, and splits several choices', () => {
    const result = { action: 'accept', content: { q1: 'sqlite', q2: 'Lint, test, lint', q3: 'mine', q4: '' } }
    expect(answersFrom([choice, many, custom, open], result)).toStrictEqual({ q1: 'SQLite', q2: ['lint', 'test'], q3: 'mine' })
    expect(answersFrom([choice], { action: 'accept', content: { q1: 'postgres' } })).toStrictEqual({ q1: 'postgres' })
    expect(answersFrom([many], { action: 'accept', content: { q2: ['Test'] } })).toStrictEqual({ q2: ['test'] })
    expect(answersFrom([open], { action: 'accept', content: { q4: 3 } })).toStrictEqual({ q4: '3' })
  })

  it('gives nothing for a cancel, a decline, a missing required answer or a malformed result', () => {
    expect(answersFrom([choice], { action: 'cancel' })).toBeUndefined()
    expect(answersFrom([choice], { action: 'decline' })).toBeUndefined()
    expect(answersFrom([choice], { action: 'accept', content: { q1: '  ' } })).toBeUndefined()
    expect(answersFrom([choice], { action: 'accept' })).toBeUndefined()
    expect(answersFrom([open], { action: 'accept', content: [] })).toStrictEqual({})
    expect(answersFrom([choice], 'accept')).toBeUndefined()
  })
})
