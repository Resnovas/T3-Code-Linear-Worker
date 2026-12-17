/**
 * @file tests/src/acp/prompt.spec.ts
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
import { Option } from 'effect'
import { buildMessage, INSTRUCTIONS_NOTE, renderMentions, sessionIdFor, stripSkills, threadIdFrom, titleFrom } from '../../../src/acp/prompt.js'

describe('session ids', () => {
  it('turn a thread id into a session id and back', () => {
    expect(sessionIdFor('thr-synthetic-1')).toBe('dGhyLXN5bnRoZXRpYy0x')
    expect(threadIdFrom(sessionIdFor('thr:ünï/1'))).toStrictEqual(Option.some('thr:ünï/1'))
  })

  it('refuse ids this agent did not make', () => {
    expect(threadIdFrom('x')).toStrictEqual(Option.none())
    expect(threadIdFrom('')).toStrictEqual(Option.none())
    expect(threadIdFrom('has space')).toStrictEqual(Option.none())
    expect(threadIdFrom('dGhy=')).toStrictEqual(Option.none())
    expect(threadIdFrom('_w')).toStrictEqual(Option.none())
  })
})

describe('stripSkills', () => {
  it('removes a first line of skill names and the blank line after it', () => {
    expect(stripSkills('/review /tests\n\nContext: https://example.test/1\n\nFix it.')).toBe('Context: https://example.test/1\n\nFix it.')
    expect(stripSkills('/review\r\n\r\nFix it.')).toBe('Fix it.')
    expect(stripSkills('/review\nFix it.')).toBe('Fix it.')
    expect(stripSkills('/review')).toBe('')
  })

  it('leaves any other first line alone', () => {
    expect(stripSkills('/review this file\n\nFix it.')).toBe('/review this file\n\nFix it.')
    expect(stripSkills('Fix /review\n\nNow.')).toBe('Fix /review\n\nNow.')
    expect(stripSkills('')).toBe('')
  })
})

describe('titleFrom', () => {
  it('takes the first line after Context:, else the first line, cut to 80 characters', () => {
    expect(titleFrom('Context: https://example.test/1\n\n  Fix the login bug  \nMore.')).toBe('Fix the login bug')
    expect(titleFrom('\n\nFirst line\nSecond')).toBe('First line')
    expect(titleFrom('x'.repeat(100))).toBe('x'.repeat(80))
    expect(titleFrom('word '.repeat(30))).toBe('word '.repeat(16).trim())
    expect(titleFrom('Context: https://example.test/1\n\n')).toBeUndefined()
    expect(titleFrom('')).toBeUndefined()
  })
})

const ISSUE = '<issue id="6e37" label="RES-89" href="https://linear.app/resnovas/issue/RES-89/house-rule" />'
const TITLED = '<issue id="6e37" label="RES-89 House rule: agent commit identity &amp; &quot;PAT&quot; [mapping]" href="https://linear.app/resnovas/issue/RES-89/house-rule" />'

describe('renderMentions', () => {
  it('writes a Linear mention as a Markdown link, or as its label for a title', () => {
    expect(renderMentions('Build ' + ISSUE + '. Read it.', 'link')).toBe('Build [RES-89](https://linear.app/resnovas/issue/RES-89/house-rule). Read it.')
    expect(renderMentions('Build ' + ISSUE + '. Read it.', 'label')).toBe('Build RES-89. Read it.')
  })

  it('decodes the label, escapes it for Markdown and keeps the link intact', () => {
    expect(renderMentions(TITLED, 'link')).toBe('[RES-89 House rule: agent commit identity & "PAT" \\[mapping\\]](https://linear.app/resnovas/issue/RES-89/house-rule)')
    expect(renderMentions('<issue label="A" href="https://x.test/a(b)" />', 'link')).toBe('[A](https://x.test/a%28b%29)')
  })

  it('falls back to the label without a web link, and leaves tags without a label alone', () => {
    expect(renderMentions('<user id="u1" label="Jonathan" />', 'link')).toBe('Jonathan')
    expect(renderMentions('<issue label="A" href="javascript:alert(1)" />', 'link')).toBe('A')
    expect(renderMentions('<issue id="1" />', 'link')).toBe('<issue id="1" />')
    expect(renderMentions('<issue label="  " href="https://x.test" />', 'label')).toBe('<issue label="  " href="https://x.test" />')
    expect(renderMentions('Use a <div> here', 'link')).toBe('Use a <div> here')
  })
})

describe('mentions in a first message', () => {
  it('titles the thread with labels and sends links, with the request before the instructions', () => {
    const first = { type: 'text', text: 'Build ' + ISSUE + '. Read the issue and its comments, make the change, run the relevant checks, and push your work.' }
    const second = { type: 'text', text: 'Please resolve the conflicts with #120 from ' + TITLED + '.' }
    const built = buildMessage([{ type: 'text', text: 'Follow the house rules.' }, first, second], 'forward')
    expect(built.title).toBe('Build RES-89. Read the issue and its comments, make the change, run the relevant')
    expect(built.message.startsWith('Build [RES-89](https://linear.app/resnovas/issue/RES-89/house-rule). Read the issue')).toBe(true)
    expect(built.message).toContain('Please resolve the conflicts with #120 from [RES-89 House rule')
    expect(built.message).not.toContain('<issue')
    expect(built.message.endsWith('---\n\n' + INSTRUCTIONS_NOTE + '\n\nFollow the house rules.')).toBe(true)
  })
})

describe('buildMessage', () => {
  const instructions = { type: 'text', text: 'Follow the house rules.\n\n' }
  const input = { type: 'text', text: '/fix\n\nContext: https://example.test/1\n\nFix it.\n' }

  it('forwards the instructions with a note, drops them, or treats them as input', () => {
    expect(buildMessage([instructions, input], 'forward')).toStrictEqual({
      message: 'Context: https://example.test/1\n\nFix it.\n\n---\n\n' + INSTRUCTIONS_NOTE + '\n\nFollow the house rules.',
      title: 'Fix it.',
    })
    expect(buildMessage([instructions, input], 'none')).toStrictEqual({ message: 'Context: https://example.test/1\n\nFix it.', title: 'Fix it.' })
    expect(buildMessage([instructions, input], 'absent')).toStrictEqual({
      message: 'Follow the house rules.\n\nContext: https://example.test/1\n\nFix it.',
      title: 'Fix it.',
    })
  })

  it('takes a single text block as input even on the first prompt', () => {
    expect(buildMessage([input], 'forward')).toStrictEqual({ message: 'Context: https://example.test/1\n\nFix it.', title: 'Fix it.' })
  })

  it('only treats a first text block as instructions, and leaves attachments to the upload', () => {
    const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' }
    expect(buildMessage([image, instructions, input], 'forward').message).toBe('Follow the house rules.\n\nContext: https://example.test/1\n\nFix it.')
  })

  it('turns links and text resources into text, and says what else was left out besides attachments', () => {
    const blocks = [
      { type: 'text', text: 'See these.' },
      { type: 'resource_link', uri: 'https://example.test/spec', name: 'spec' },
      { type: 'resource', resource: { uri: 'file:///notes.md', text: 'Notes inside.' } },
      { type: 'resource', resource: { uri: 'file:///photo.png', blob: 'AAAA' } },
      { type: 'audio', data: 'AAAA' },
      { type: '' },
      'not a block',
      { type: 'text', text: '   ' },
    ]
    expect(buildMessage(blocks, 'absent')).toStrictEqual({
      message: [
        'See these.',
        'https://example.test/spec',
        'Notes inside.',
        '[An attachment was left out: this agent does not take audio yet.]',
        '[An attachment was left out: this agent does not take unknown yet.]',
        '[An attachment was left out: this agent does not take unknown yet.]',
      ].join('\n\n'),
      title: 'See these.',
    })
  })

  it('gives an empty message when there is nothing to send', () => {
    expect(buildMessage([], 'forward')).toStrictEqual({ message: '', title: undefined })
    expect(buildMessage([instructions, { type: 'text', text: '/only-a-skill' }], 'forward')).toStrictEqual({ message: INSTRUCTIONS_NOTE + '\n\nFollow the house rules.', title: undefined })
    expect(buildMessage([instructions, { type: 'text', text: '/only-a-skill' }], 'none')).toStrictEqual({ message: '', title: undefined })
  })
})
