/**
 * @file src/acp/attachments.ts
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

// Pure helpers that pick the images and files of a prompt to upload to T3
// Code, within T3's limits, and say in one sentence why any is left out.

/** The image types T3 Code takes. */
const IMAGE_TYPES: ReadonlyMap<string, string> = new Map([['image/gif', 'gif'], ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']])

/** T3's size limit for one image, 10 MiB. */
const IMAGE_LIMIT = 10 * 1024 * 1024

/** T3's size limit for one file, 50 MiB. */
const FILE_LIMIT = 50 * 1024 * 1024

/** The most attachments T3 takes with one message. */
const MAX_ATTACHMENTS = 8

/** Base64 text, in the standard or URL-safe alphabet, with optional padding and line breaks. */
const BASE64 = /^[A-Za-z0-9+/_\s-]*={0,2}\s*$/

/**
 * One attachment to upload: what T3 is told about it and its bytes.
 *
 * @example
 * ```ts
 * import type { PlannedUpload } from './attachments.js'
 *
 * const upload: PlannedUpload = { type: 'image', name: 'image-1.png', mimeType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) }
 * ```
 */
export interface PlannedUpload {
  /** Whether T3 treats it as an image or a plain file. */
  readonly type: 'image' | 'file'
  /** The file name T3 shows. */
  readonly name: string
  /** The media type. */
  readonly mimeType: string
  /** The bytes. */
  readonly bytes: Uint8Array
}

/**
 * The attachments of a prompt: those to upload, in order, and one sentence
 * for each one left out.
 *
 * @example
 * ```ts
 * import type { AttachmentPlan } from './attachments.js'
 *
 * const plan: AttachmentPlan = { uploads: [], notes: ['[An attachment was left out: its data could not be read.]'] }
 * ```
 */
export interface AttachmentPlan {
  /** The attachments to upload. */
  readonly uploads: ReadonlyArray<PlannedUpload>
  /** One sentence per attachment left out. */
  readonly notes: ReadonlyArray<string>
}

/**
 * Tells whether a value is a plain object.
 *
 * @param value - Any value.
 * @returns True for an object that is not an array.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Tells whether a prompt block carries bytes to upload: an image, or a file
 * resource with its content as a base64 blob.
 *
 * @example
 * ```ts
 * import { isAttachmentBlock } from './attachments.js'
 *
 * isAttachmentBlock({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }) // => true
 * isAttachmentBlock({ type: 'text', text: 'Hello' }) // => false
 * ```
 * @param block - One prompt block.
 * @returns True for an image or a file resource with a blob.
 */
export function isAttachmentBlock(block: unknown): boolean {
  if (!isRecord(block)) return false
  if (block['type'] === 'image') return true
  return block['type'] === 'resource' && isRecord(block['resource']) && typeof block['resource']['blob'] === 'string'
}

/**
 * Writes the sentence for an attachment left out, in the form the message
 * to T3 carries it.
 *
 * @example
 * ```ts
 * import { leftOut } from './attachments.js'
 *
 * leftOut('its data could not be read') // => '[An attachment was left out: its data could not be read.]'
 * ```
 * @param reason - Why, as a clause.
 * @returns The sentence.
 */
export function leftOut(reason: string): string {
  return '[An attachment was left out: ' + reason + '.]'
}

/**
 * Decodes base64 text.
 *
 * @param data - The base64 text.
 * @returns The bytes, or undefined when the text is not base64 or holds nothing.
 */
function decodeBase64(data: unknown): Uint8Array | undefined {
  if (typeof data !== 'string' || !BASE64.test(data)) return undefined
  const bytes = Buffer.from(data, 'base64')
  return bytes.length === 0 ? undefined : new Uint8Array(bytes)
}

/**
 * Takes the last part of a resource address as a file name.
 *
 * @param uri - The resource address, if any.
 * @param index - The attachment's number, for a name when the address has none.
 * @returns The file name, at most 255 characters.
 */
function fileName(uri: unknown, index: number): string {
  const last = typeof uri === 'string' ? (uri.split(/[/\\]/).at(-1) ?? '').split(/[?#]/)[0] ?? '' : ''
  return (last === '' ? 'file-' + String(index) : last).slice(0, 255)
}

/**
 * Checks one image block against T3's types and size limit.
 *
 * @param block - An `image` content block from the prompt.
 * @param index - The attachment's number, from 1.
 * @returns The upload, or the reason it is left out.
 */
function planImage(block: Readonly<Record<string, unknown>>, index: number): PlannedUpload | string {
  const mimeType = typeof block['mimeType'] === 'string' ? block['mimeType'].toLowerCase() : ''
  const extension = IMAGE_TYPES.get(mimeType)
  if (extension === undefined) return 'T3 Code takes only GIF, JPEG, PNG and WebP images, and this one is ' + (mimeType === '' ? 'of no stated type' : mimeType)
  const bytes = decodeBase64(block['data'])
  if (bytes === undefined) return 'its data could not be read'
  if (bytes.length > IMAGE_LIMIT) return 'the image is larger than T3 Code\'s limit of 10 MB'
  return { type: 'image', name: 'image-' + String(index) + '.' + extension, mimeType, bytes }
}

/**
 * Checks one file resource block against T3's size limit.
 *
 * @param resource - The block's resource.
 * @param index - The attachment's number, from 1.
 * @returns The upload, or the reason it is left out.
 */
function planFile(resource: Readonly<Record<string, unknown>>, index: number): PlannedUpload | string {
  const bytes = decodeBase64(resource['blob'])
  if (bytes === undefined) return 'its data could not be read'
  if (bytes.length > FILE_LIMIT) return 'the file is larger than T3 Code\'s limit of 50 MB'
  const mimeType = typeof resource['mimeType'] === 'string' && resource['mimeType'] !== '' ? resource['mimeType'].slice(0, 100) : 'application/octet-stream'
  return { type: 'file', name: fileName(resource['uri'], index), mimeType, bytes }
}

/**
 * Picks the attachments of a prompt to upload, in order: images of a type T3
 * takes and within its size limit, and file resources within theirs, up to
 * eight in all. Each one left out gets a sentence saying why; other blocks
 * are ignored.
 *
 * @example
 * ```ts
 * import { planAttachments } from './attachments.js'
 *
 * planAttachments([{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }]).uploads[0]?.name // => 'image-1.png'
 * planAttachments([{ type: 'image', data: 'AAAA', mimeType: 'image/tiff' }]).notes
 * // => ['[An attachment was left out: T3 Code takes only GIF, JPEG, PNG and WebP images, and this one is image/tiff.]']
 * ```
 * @param blocks - The prompt's content blocks.
 * @returns The uploads and the sentences for those left out.
 */
export function planAttachments(blocks: ReadonlyArray<unknown>): AttachmentPlan {
  const uploads: Array<PlannedUpload> = []
  const notes: Array<string> = []
  let index = 0
  for (const block of blocks) {
    if (!isRecord(block) || !isAttachmentBlock(block)) continue
    index += 1
    const planned = block['type'] === 'image' ? planImage(block, index) : planFile(block['resource'] as Readonly<Record<string, unknown>>, index)
    if (typeof planned === 'string') notes.push(leftOut(planned))
    else if (uploads.length >= MAX_ATTACHMENTS) notes.push(leftOut('T3 Code takes at most ' + String(MAX_ATTACHMENTS) + ' attachments with one message'))
    else uploads.push(planned)
  }
  return { uploads, notes }
}
