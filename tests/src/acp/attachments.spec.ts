/**
 * @file tests/src/acp/attachments.spec.ts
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
import { isAttachmentBlock, leftOut, planAttachments } from '../../../src/acp/attachments.js'

// Prompt blocks planned as T3 uploads within T3's limits. Every byte is synthetic.

const bytes = Buffer.from([1, 2, 3, 4])
const image = (mimeType: string, data = bytes.toString('base64')) => ({ type: 'image', mimeType, data })
const file = (resource: Record<string, unknown>) => ({ type: 'resource', resource })

describe('isAttachmentBlock', () => {
  it('takes images and resources with bytes, and nothing else', () => {
    expect(isAttachmentBlock(image('image/png'))).toBe(true)
    expect(isAttachmentBlock(file({ uri: 'file:///a.pdf', blob: 'AAAA' }))).toBe(true)
    expect(isAttachmentBlock(file({ uri: 'file:///a.md', text: 'Notes.' }))).toBe(false)
    expect(isAttachmentBlock({ type: 'text', text: 'Hi.' })).toBe(false)
    expect(isAttachmentBlock('image')).toBe(false)
  })
})

describe('planAttachments', () => {
  it('names images by number and type, and files by their name', () => {
    const plan = planAttachments([
      { type: 'text', text: 'Look.' },
      image('image/PNG'),
      image('image/jpeg'),
      file({ uri: 'file:///home/example/report.pdf?x=1', blob: bytes.toString('base64'), mimeType: 'application/pdf' }),
      file({ blob: bytes.toString('base64') }),
    ])
    expect(plan.notes).toStrictEqual([])
    expect(plan.uploads.map((upload) => [upload.type, upload.name, upload.mimeType])).toStrictEqual([
      ['image', 'image-1.png', 'image/png'],
      ['image', 'image-2.jpg', 'image/jpeg'],
      ['file', 'report.pdf', 'application/pdf'],
      ['file', 'file-4', 'application/octet-stream'],
    ])
    expect(Buffer.from(plan.uploads[0]?.bytes ?? [])).toStrictEqual(bytes)
  })

  it('leaves out what T3 does not take, saying why', () => {
    const large = Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64')
    const huge = Buffer.alloc(50 * 1024 * 1024 + 1).toString('base64')
    const plan = planAttachments([image('image/bmp'), image(''), image('image/png', '***'), image('image/png', ''), image('image/png', large), file({ blob: huge }), file({ blob: '***' })])
    expect(plan.uploads).toStrictEqual([])
    expect(plan.notes).toStrictEqual([
      leftOut('T3 Code takes only GIF, JPEG, PNG and WebP images, and this one is image/bmp'),
      leftOut('T3 Code takes only GIF, JPEG, PNG and WebP images, and this one is of no stated type'),
      leftOut('its data could not be read'),
      leftOut('its data could not be read'),
      leftOut('the image is larger than T3 Code\'s limit of 10 MB'),
      leftOut('the file is larger than T3 Code\'s limit of 50 MB'),
      leftOut('its data could not be read'),
    ])
  })

  it('sends at most eight attachments with one message', () => {
    const plan = planAttachments(Array.from({ length: 9 }, () => image('image/webp')))
    expect(plan.uploads).toHaveLength(8)
    expect(plan.notes).toStrictEqual(['[An attachment was left out: T3 Code takes at most 8 attachments with one message.]'])
  })
})
