/**
 * @file src/acp/prompt.ts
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

import { Option } from 'effect'
import { isAttachmentBlock } from './attachments.js'

// Pure helpers that turn the worker's prompt blocks into the one message a T3
// thread receives, and the session id into the T3 thread id and back.

/**
 * The title of a thread this program launched and has not sent a message to
 * yet. It marks a thread that a later session in the same folder may reuse.
 *
 * @example
 * ```ts
 * import { PLACEHOLDER_TITLE } from './prompt.js'
 *
 * PLACEHOLDER_TITLE.startsWith('Linear session') // => true
 * ```
 */
export const PLACEHOLDER_TITLE = 'Linear session (waiting for its first message)'

/**
 * The line put before the worker's instructions, which name Linear tools the
 * T3 agent does not have. The instructions follow the user's text, below a
 * Markdown rule.
 *
 * @example
 * ```ts
 * import { INSTRUCTIONS_NOTE } from './prompt.js'
 *
 * INSTRUCTIONS_NOTE.endsWith('skip any step that needs them.') // => true
 * ```
 */
export const INSTRUCTIONS_NOTE = 'The Linear MCP tools named below are not connected in this T3 thread; skip any step that needs them.'

/** The longest thread title taken from a message. */
const TITLE_LENGTH = 80

/**
 * Turns a T3 thread id into the session id the worker keeps. Thread ids hold
 * `:`, so they are base64url encoded.
 *
 * @example
 * ```ts
 * import { sessionIdFor } from './prompt.js'
 *
 * sessionIdFor('thr:1') // => 'dGhyOjE'
 * ```
 * @param threadId - The T3 thread id.
 * @returns The thread id, base64url encoded.
 */
export function sessionIdFor(threadId: string): string {
  return Buffer.from(threadId, 'utf8').toString('base64url')
}

/**
 * Turns a session id back into the T3 thread id. Text that is not the
 * base64url encoding of a thread id gives nothing.
 *
 * @example
 * ```ts
 * import { threadIdFrom } from './prompt.js'
 *
 * threadIdFrom('dGhyOjE') // => { _tag: 'Some', value: 'thr:1' }
 * threadIdFrom('models-1') // => { _tag: 'None' }
 * ```
 * @param sessionId - The session id from the worker.
 * @returns The thread id, or none.
 */
export function threadIdFrom(sessionId: string): Option.Option<string> {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return Option.none()
  const threadId = Buffer.from(sessionId, 'base64url').toString('utf8')
  if (threadId === '' || sessionIdFor(threadId) !== sessionId) return Option.none()
  return Option.some(threadId)
}

/**
 * Tells whether a value is a plain object.
 *
 * @param value - Any decoded JSON value.
 * @returns True for an object that is not an array or null.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Reads a text block's text.
 *
 * @param block - One prompt block.
 * @returns The text, or undefined when the block is not a text block.
 */
function textOf(block: unknown): string | undefined {
  return isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string' ? block['text'] : undefined
}

/**
 * Removes the worker's skills line from the start of one input: a first line
 * of `/name` words, and the blank line after it. The T3 agent does not know
 * Linear's skills.
 *
 * @example
 * ```ts
 * import { stripSkills } from './prompt.js'
 *
 * stripSkills('/review /tests\n\nContext: https://example.test/1\n\nFix it.') // => 'Context: https://example.test/1\n\nFix it.'
 * ```
 * @param text - One input's text.
 * @returns The text without the skills line.
 */
export function stripSkills(text: string): string {
  const match = /^\/\S+(?: \/\S+)*[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)?/.exec(text)
  return match === null ? text : text.slice(match[0].length)
}

/**
 * Builds the text for a block that is not plain text.
 *
 * @param block - One prompt block.
 * @returns The text to send in its place.
 */
function otherBlockText(block: unknown): string {
  if (isRecord(block) && block['type'] === 'resource_link' && typeof block['uri'] === 'string') return block['uri']
  if (isRecord(block) && block['type'] === 'resource' && isRecord(block['resource'])) {
    const text = block['resource']['text']
    if (typeof text === 'string') return text
  }
  const type = isRecord(block) && typeof block['type'] === 'string' && block['type'] !== '' ? block['type'] : 'unknown'
  return '[An attachment was left out: this agent does not take ' + (type === 'resource' ? 'files' : type) + ' yet.]'
}

/**
 * What to do with the worker's instructions, which it sends as the first block
 * of the first prompt of a new session only: forward them with a note, drop
 * them, or treat every block as the user's (any later prompt, and a resumed
 * session's first).
 *
 * @example
 * ```ts
 * import type { InstructionsMode } from './prompt.js'
 *
 * const mode: InstructionsMode = 'forward'
 * ```
 */
export type InstructionsMode = 'forward' | 'none' | 'absent'

/**
 * The message for T3 and the title the user's text suggests.
 *
 * @example
 * ```ts
 * import type { PromptMessage } from './prompt.js'
 *
 * const message: PromptMessage = { message: 'Fix it.', title: 'Fix it.' }
 * ```
 */
export interface PromptMessage {
  /** The whole message, its parts joined with a blank line. */
  readonly message: string
  /** The first line of the user's own text, at most 80 characters, if there is one. */
  readonly title: string | undefined
}

/** A Linear mention: a self-closing tag such as `<issue id="..." label="RES-89" href="..." />`. */
const MENTION = /<([a-z][a-z-]*)((?:\s+[A-Za-z][\w-]*="[^"]*")*)\s*\/>/g

/** One attribute of a mention tag. */
const ATTRIBUTE = /([A-Za-z][\w-]*)="([^"]*)"/g

/** The character references Linear writes inside attribute values. */
const ENTITIES: Readonly<Record<string, string>> = { '&quot;': '"', '&#34;': '"', '&apos;': '\'', '&#39;': '\'', '&lt;': '<', '&gt;': '>', '&amp;': '&' }

/**
 * Reads a mention tag's attributes, with character references decoded.
 *
 * @param attributes - The text between the tag name and `/>`.
 * @returns Each attribute's value by its name.
 */
function mentionAttributes(attributes: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>()
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    const value = (match[2] ?? '').replace(
      /&(?:quot|#34|apos|#39|lt|gt|amp);/g,
      /**
       * Decodes one character reference.
       *
       * @param entity - The reference, such as `&amp;`.
       * @returns The character it stands for.
       */
      (entity) => ENTITIES[entity] ?? entity,
    )
    values.set(match[1] ?? '', value)
  }
  return values
}

/**
 * How `renderMentions` writes a mention: a Markdown link to it, or its label
 * alone, as a thread title needs.
 *
 * @example
 * ```ts
 * import type { MentionForm } from './prompt.js'
 *
 * const form: MentionForm = 'link'
 * ```
 */
export type MentionForm = 'link' | 'label'

/**
 * Writes the Linear mentions in a message, such as
 * `<issue id="..." label="RES-89" href="https://linear.app/..." />`, as T3
 * shows them best: a Markdown link `[RES-89](https://linear.app/...)`, or just
 * `RES-89` in a title. A tag without a label is left as it is.
 *
 * @example
 * ```ts
 * import { renderMentions } from './prompt.js'
 *
 * renderMentions('Build <issue id="1" label="RES-89" href="https://linear.app/x/issue/RES-89" />.', 'link')
 * // => 'Build [RES-89](https://linear.app/x/issue/RES-89).'
 * renderMentions('Build <issue id="1" label="RES-89" href="https://linear.app/x/issue/RES-89" />.', 'label') // => 'Build RES-89.'
 * ```
 * @param text - Text from Linear.
 * @param form - Whether to write each mention as a link or as its label.
 * @returns The text with its mentions written out.
 */
export function renderMentions(text: string, form: MentionForm): string {
  return text.replace(
    MENTION,
    /**
     * Writes one mention.
     *
     * @param tag - The whole tag.
     * @param _name - The tag name, such as `issue`.
     * @param attributes - The tag's attributes.
     * @returns The mention as a link or a label, or the tag when it has no label.
     */
    (tag: string, _name: string, attributes: string) => {
      const values = mentionAttributes(attributes)
      const label = values.get('label')?.trim()
      if (label === undefined || label === '') return tag
      const href = values.get('href')
      if (form === 'label' || href === undefined || !/^https?:\/\/\S+$/.test(href)) return label
      return '[' + label.replace(/[[\]\\]/g, '\\$&') + '](' + href.replaceAll('(', '%28').replaceAll(')', '%29') + ')'
    },
  )
}

/**
 * Cuts a title to TITLE_LENGTH characters, at a space when one is in the
 * second half, so the title does not end inside a word.
 *
 * @param line - One trimmed line.
 * @returns The line, at most TITLE_LENGTH characters long.
 */
function clipTitle(line: string): string {
  if (line.length <= TITLE_LENGTH) return line
  const cut = line.slice(0, TITLE_LENGTH + 1).lastIndexOf(' ')
  return (cut > TITLE_LENGTH / 2 ? line.slice(0, cut) : line.slice(0, TITLE_LENGTH)).trim()
}

/**
 * Picks a thread title from the user's text: the first non-empty line after
 * the worker's `Context:` line, or the first non-empty line when there is no
 * such line. Linear mentions become their labels, and a line longer than 80
 * characters is cut at a space.
 *
 * @example
 * ```ts
 * import { titleFrom } from './prompt.js'
 *
 * titleFrom('Context: https://example.test/1\n\nFix the login bug\nIt fails.') // => 'Fix the login bug'
 * titleFrom('Build <issue id="1" label="RES-89" href="https://linear.app/x/issue/RES-89" />.') // => 'Build RES-89.'
 * ```
 * @param text - The user's text.
 * @returns The title, or undefined when there is no text to take it from.
 */
export function titleFrom(text: string): string | undefined {
  const lines = text.split(/\r?\n/)
  const context = lines.findIndex(
    /**
     * Finds the worker's context line.
     *
     * @param line - One line.
     * @returns True for the `Context:` line.
     */
    (line) => line.startsWith('Context:'),
  )
  for (const line of context === -1 ? lines : lines.slice(context + 1)) {
    const trimmed = renderMentions(line, 'label').trim()
    if (trimmed !== '') return clipTitle(trimmed)
  }
  return undefined
}

/**
 * Builds the message a T3 thread receives from the worker's prompt blocks.
 * Text blocks are kept, each without a leading skills line; a resource link
 * becomes its address and an embedded text resource its text; an image or a
 * file resource with a blob is left for the attachment upload; anything else,
 * such as audio, becomes one line saying it was left out. Linear mentions in
 * the user's text become Markdown links. The parts are joined with a blank
 * line. On a new session's first prompt with at least two text blocks, the
 * first block is the worker's instructions, handled as the mode says: when
 * forwarded, they come after the user's text, below a rule and the note, so
 * the request is what the thread opens with.
 *
 * @example
 * ```ts
 * import { buildMessage } from './prompt.js'
 *
 * buildMessage([{ type: 'text', text: 'Be brief.\n\n' }, { type: 'text', text: 'Context: https://example.test/1\n\nFix it.' }], 'none')
 * // => { message: 'Context: https://example.test/1\n\nFix it.', title: 'Fix it.' }
 * ```
 * @param blocks - The `prompt` array of `session/prompt`.
 * @param mode - What to do with the worker's instructions.
 * @returns The message and the title it suggests.
 */
export function buildMessage(blocks: ReadonlyArray<unknown>, mode: InstructionsMode): PromptMessage {
  const textBlocks = blocks.filter(
    /**
     * Keeps text blocks.
     *
     * @param block - One prompt block.
     * @returns True for a text block.
     */
    (block) => textOf(block) !== undefined,
  ).length
  const hasInstructions = mode !== 'absent' && textBlocks >= 2 && textOf(blocks[0]) !== undefined
  const parts: Array<string> = []
  const userText: Array<string> = []
  let instructions: string | undefined
  blocks.forEach(
    /**
     * Adds one block's text to the message.
     *
     * @param block - One prompt block.
     * @param index - Its position in the prompt.
     */
    (block, index) => {
      const text = textOf(block)
      if (hasInstructions && index === 0) {
        if (mode === 'forward' && text !== undefined) instructions = INSTRUCTIONS_NOTE + '\n\n' + text.trimEnd()
        return
      }
      if (text === undefined) {
        if (!isAttachmentBlock(block)) parts.push(otherBlockText(block))
        return
      }
      const own = stripSkills(text).trimEnd()
      if (own.trim() === '') return
      parts.push(renderMentions(own, 'link'))
      userText.push(own)
    },
  )
  if (instructions !== undefined) parts.push(parts.length === 0 ? instructions : '---\n\n' + instructions)
  return { message: parts.join('\n\n'), title: titleFrom(userText.join('\n\n')) }
}
