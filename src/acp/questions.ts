/**
 * @file src/acp/questions.ts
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

import type { Question } from '../threads.js'

// Pure helpers that turn T3's questions into the form Linear's worker shows
// with `elicitation/create`, and the worker's answer back into T3's answers.
// The worker accepts only single-choice and free-text fields, and gives one
// value per field, so a question with several answers becomes free text.

/** The most characters of a field description the worker shows. */
const DESCRIPTION_LIMIT = 1024

/** The most choices one field may offer the worker. */
const CHOICE_LIMIT = 100

/** The longest choice value the worker takes. */
const VALUE_LIMIT = 256

/** The sentence shown above the questions. */
const FORM_MESSAGE = 'T3 Code has a question for this session.'

/**
 * One field of the form: a single choice, or free text.
 *
 * @example
 * ```ts
 * import type { FormField } from './questions.js'
 *
 * const field: FormField = { type: 'string', title: 'Database', description: 'Which one?', oneOf: [{ const: 'postgres', title: 'Postgres' }] }
 * ```
 */
export interface FormField {
  /** Always text: the worker gives one text value per field. */
  readonly type: 'string'
  /** The question's short header, when it has one. */
  readonly title?: string
  /** The question, with its choices when the field is free text. */
  readonly description: string
  /** The choices of a single-choice field. */
  readonly oneOf?: ReadonlyArray<{ readonly const: string; readonly title: string }>
}

/**
 * The parameters of `elicitation/create`, without the session id.
 *
 * @example
 * ```ts
 * import type { ElicitationForm } from './questions.js'
 *
 * const form: ElicitationForm = { mode: 'form', message: 'A question.', requestedSchema: { type: 'object', properties: {}, required: [] } }
 * ```
 */
export interface ElicitationForm {
  /** A form, the only mode the worker shows. */
  readonly mode: 'form'
  /** The sentence shown above the questions. */
  readonly message: string
  /** One field per question, keyed by the question id. */
  readonly requestedSchema: {
    readonly type: 'object'
    readonly properties: Readonly<Record<string, FormField>>
    readonly required: ReadonlyArray<string>
  }
}

/**
 * The answers T3 takes, keyed by question id: one value, or several for a
 * question that allows more than one.
 *
 * @example
 * ```ts
 * import type { Answers } from './questions.js'
 *
 * const answers: Answers = { q1: 'postgres', q2: ['a', 'b'] }
 * ```
 */
export type Answers = Readonly<Record<string, string | ReadonlyArray<string>>>

/** One choice of a T3 question. */
type QuestionOption = Question['options'][number]

/**
 * The value T3 expects for a choice: its value, else its label.
 *
 * @param option - One choice of a T3 question.
 * @returns The value to answer with.
 */
function choiceValue(option: QuestionOption): string {
  return option.value !== undefined && option.value !== null && option.value !== '' ? option.value : option.label
}

/**
 * Removes choices whose label repeats, as the worker shows one choice per label.
 *
 * @param options - The question's choices.
 * @returns The choices with distinct labels, in order.
 */
function distinctChoices(options: ReadonlyArray<QuestionOption>): ReadonlyArray<QuestionOption> {
  const seen = new Set<string>()
  return options.filter(
    /**
     * Keeps the first choice with each label.
     *
     * @param option - A choice.
     * @returns True the first time a label is seen.
     */
    (option) => {
      if (seen.has(option.label)) return false
      seen.add(option.label)
      return true
    },
  )
}

/**
 * Cuts a description to the length the worker shows.
 *
 * @param text - The description.
 * @returns The description, at most {@link DESCRIPTION_LIMIT} characters.
 */
function clip(text: string): string {
  return text.length <= DESCRIPTION_LIMIT ? text : text.slice(0, DESCRIPTION_LIMIT - 3) + '...'
}

/**
 * Lists the choices as lines, with their descriptions.
 *
 * @param options - The choices.
 * @returns One line per choice.
 */
function choiceLines(options: ReadonlyArray<QuestionOption>): string {
  return options.map(
    /**
     * Writes one choice.
     *
     * @param option - A choice.
     * @returns The line.
     */
    (option) => '- ' + option.label + (option.description !== undefined && option.description !== null && option.description !== '' ? ': ' + option.description : ''),
  ).join('\n')
}

/**
 * Tells whether a question fits a single-choice field: it has choices, takes
 * one of them only, and every choice fits the worker's limits.
 *
 * @param question - A question T3 asks.
 * @param options - Its distinct choices.
 * @returns True when a single-choice field can carry it.
 */
function singleChoice(question: Question, options: ReadonlyArray<QuestionOption>): boolean {
  if (options.length === 0 || options.length > CHOICE_LIMIT) return false
  if (question.multiSelect === true || question.allowCustomAnswer === true) return false
  return options.every(
    /**
     * Checks one choice value's length.
     *
     * @param option - A choice.
     * @returns True when the value fits.
     */
    (option) => choiceValue(option).length <= VALUE_LIMIT,
  )
}

/**
 * Builds the field for one question. A single choice keeps its choices; any
 * other question becomes free text that lists its choices and says how to
 * answer.
 *
 * @param question - A question T3 asks.
 * @returns The form field that asks it.
 */
function fieldFor(question: Question): FormField {
  const options = distinctChoices(question.options)
  const header = question.header?.trim() ?? ''
  const titled = header === '' ? {} : { title: header }
  const described = options.some(
    /**
     * Tells whether a choice has a description.
     *
     * @param option - A choice.
     * @returns True when it has one.
     */
    (option) => option.description !== undefined && option.description !== null && option.description !== '',
  )
  if (singleChoice(question, options)) {
    return {
      type: 'string',
      ...titled,
      description: clip(described ? question.question + '\n\n' + choiceLines(options) : question.question),
      oneOf: options.map(
        /**
         * Makes one choice of the field.
         *
         * @param option - A choice.
         * @returns The value and its label.
         */
        (option) => ({ const: choiceValue(option), title: option.label }),
      ),
    }
  }
  if (options.length === 0) return { type: 'string', ...titled, description: clip(question.question) }
  const hint = question.multiSelect === true ? 'Give one or more of these, separated by commas.' : 'Give one of these, or an answer of your own.'
  return { type: 'string', ...titled, description: clip(question.question + '\n\n' + choiceLines(options) + '\n\n' + hint) }
}

/**
 * Builds the `elicitation/create` form for T3's questions: one field per
 * question, required unless T3 says it is optional, using only the field
 * shapes the worker accepts.
 *
 * @example
 * ```ts
 * import { elicitationFor } from './questions.js'
 *
 * elicitationFor([{ id: 'q1', header: 'Database', question: 'Which one?', options: [{ label: 'Postgres', value: 'postgres' }] }])?.requestedSchema.required
 * // => ['q1']
 * ```
 * @param questions - The questions of one pending request.
 * @returns The form, or undefined when there is nothing to ask.
 */
export function elicitationFor(questions: ReadonlyArray<Question>): ElicitationForm | undefined {
  if (questions.length === 0) return undefined
  const properties: Record<string, FormField> = {}
  const required: Array<string> = []
  for (const question of questions) {
    properties[question.id] = fieldFor(question)
    if (question.required !== false) required.push(question.id)
  }
  return { mode: 'form', message: FORM_MESSAGE, requestedSchema: { type: 'object', properties, required } }
}

/**
 * Splits a free-text answer that names several choices: commas, semicolons
 * and line breaks separate them.
 *
 * @example
 * ```ts
 * import { splitChoices } from './questions.js'
 *
 * splitChoices('Postgres, SQLite\nRedis') // => ['Postgres', 'SQLite', 'Redis']
 * ```
 * @param text - The answer.
 * @returns The parts, trimmed, without empty ones.
 */
export function splitChoices(text: string): ReadonlyArray<string> {
  return text.split(/[,;\n]/).map(
    /**
     * Trims one part.
     *
     * @param part - The text between two separators.
     * @returns It without surrounding spaces.
     */
    (part) => part.trim(),
  ).filter(
    /**
     * Drops an empty part.
     *
     * @param part - A trimmed part.
     * @returns True when it has text.
     */
    (part) => part !== '',
  )
}

/**
 * Maps an answer to the value T3 expects: a choice's value when the answer
 * names the choice by value or by label, else the answer itself.
 *
 * @param question - The question answered.
 * @param text - One answer, as the worker gave it.
 * @returns The value for T3.
 */
function matchChoice(question: Question, text: string): string {
  const wanted = text.toLowerCase()
  const option = question.options.find(
    /**
     * Matches a choice by value or label.
     *
     * @param candidate - A choice.
     * @returns True for the choice the answer names.
     */
    (candidate) => choiceValue(candidate) === text || candidate.label.toLowerCase() === wanted,
  )
  return option === undefined ? text : choiceValue(option)
}

/**
 * Reads the text values the worker gave for one field.
 *
 * @param raw - The field's value in the worker's answer.
 * @returns The values, trimmed, without empty ones.
 */
function textsOf(raw: unknown): ReadonlyArray<string> {
  const values = Array.isArray(raw) ? raw : [raw]
  const texts: Array<string> = []
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') texts.push(value.trim())
    else if (typeof value === 'number' || typeof value === 'boolean') texts.push(String(value))
  }
  return texts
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
 * Turns the worker's answer to the form into T3's answers. Only an accepted
 * form gives answers; a cancelled or declined one, or one that leaves a
 * required question unanswered, gives none, and the question stays for an
 * answer in T3. A question with several answers takes each choice the text
 * names.
 *
 * @example
 * ```ts
 * import { answersFrom } from './questions.js'
 *
 * const questions = [{ id: 'q1', header: 'Database', question: 'Which one?', options: [{ label: 'Postgres', value: 'postgres' }] }]
 * answersFrom(questions, { action: 'accept', content: { q1: 'postgres' } }) // => { q1: 'postgres' }
 * answersFrom(questions, { action: 'cancel' }) // => undefined
 * ```
 * @param questions - The questions that were asked.
 * @param result - The result of the worker's answer.
 * @returns The answers, or undefined when the worker did not answer.
 */
export function answersFrom(questions: ReadonlyArray<Question>, result: unknown): Answers | undefined {
  if (!isRecord(result) || result['action'] !== 'accept') return undefined
  const content = isRecord(result['content']) ? result['content'] : {}
  const answers: Record<string, string | ReadonlyArray<string>> = {}
  for (const question of questions) {
    const texts = textsOf(content[question.id])
    if (texts.length === 0) {
      if (question.required !== false) return undefined
      continue
    }
    if (question.multiSelect === true) {
      answers[question.id] = [...new Set(texts.flatMap(splitChoices).map(
        /**
         * Maps one named choice to its value.
         *
         * @param part - One choice the text names.
         * @returns The value for T3.
         */
        (part) => matchChoice(question, part),
      ))]
    } else {
      answers[question.id] = matchChoice(question, texts[0] as string)
    }
  }
  return answers
}
