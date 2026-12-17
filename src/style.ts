/**
 * @file src/style.ts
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

// How `doctor` and `setup` look in a terminal: coloured status words and a
// banner. The text itself never changes, so output piped to a file or read by
// a script is the same plain text as before.
//
// Everything here is ASCII and uses only Node's own `util.styleText`, which
// writes the ANSI colour codes that the terminals on Linux, macOS and Windows 10
// and later understand. Whether to colour is decided from the standard
// NO_COLOR and FORCE_COLOR variables and from what Node knows of standard
// output, including `hasColors()`, which accounts for TERM=dumb and Windows.

import { Config, Console, Effect, Option } from 'effect'
import { styleText } from 'node:util'

/** The formats `util.styleText` accepts, such as `'green'` or `['bold', 'red']`. */
type Format = Parameters<typeof styleText>[0]

/**
 * The status words, padded so the sentences after them line up.
 *
 * @example
 * ```ts
 * import { LABELS } from './style.js'
 * 
 * LABELS.warning + 'T3 Code is not running.' // => 'WARNING T3 Code is not running.'
 * ```
 */
export const LABELS = { ok: 'OK      ', warning: 'WARNING ', fail: 'FAIL    ', info: 'INFO    ' } as const

/**
 * The indent of a detail line under a status line, as wide as a status word plus a space.
 *
 * @example
 * ```ts
 * import { DETAIL } from './style.js'
 * 
 * DETAIL + '/home/you/code' // => '          /home/you/code'
 * ```
 */
export const DETAIL = '          '

/**
 * One status word's key, such as `'ok'`.
 *
 * @example
 * ```ts
 * import type { Status } from './style.js'
 * 
 * const status: Status = 'fail'
 * ```
 */
export type Status = keyof typeof LABELS

/** The colour of each status word. */
const LABEL_FORMATS: Readonly<Record<Status, Format>> = {
  ok: ['bold', 'green'],
  warning: ['bold', 'yellow'],
  fail: ['bold', 'red'],
  info: ['bold', 'cyan'],
}

/**
 * How to dress the output for where it goes.
 *
 * @example
 * ```ts
 * import type { OutputStyle } from './style.js'
 * 
 * const plain: OutputStyle = { colour: false, banner: false }
 * ```
 */
export interface OutputStyle {
  /** Whether to write colour codes. */
  readonly colour: boolean
  /** Whether to print the banner: only for a person at a terminal. */
  readonly banner: boolean
}

/**
 * What the style is decided from.
 *
 * @example
 * ```ts
 * import { Option } from 'effect'
 * import type { StyleInputs } from './style.js'
 * 
 * const piped: StyleInputs = { noColor: Option.none(), forceColor: Option.none(), isTTY: false, hasColors: false }
 * ```
 */
export interface StyleInputs {
  /** NO_COLOR, when set to anything but the empty string. */
  readonly noColor: Option.Option<string>
  /** FORCE_COLOR, when set. */
  readonly forceColor: Option.Option<string>
  /** Whether standard output is a terminal. */
  readonly isTTY: boolean
  /** Whether that terminal shows colour, as Node's `hasColors()` reports it. */
  readonly hasColors: boolean
}

/**
 * Decides the style. FORCE_COLOR wins, as in Node: `0` or `false` turns colour
 * off and any other value turns it on, banner included, even into a pipe.
 * Otherwise a non-empty NO_COLOR turns colour off (https://no-color.org), and
 * colour needs a terminal that shows it. The banner needs only a terminal.
 *
 * @example
 * ```ts
 * import { Option } from 'effect'
 * import { chooseStyle } from './style.js'
 *
 * chooseStyle({ noColor: Option.none(), forceColor: Option.none(), isTTY: true, hasColors: true })
 * // => { colour: true, banner: true }
 * ```
 * @param inputs - The environment and what standard output is.
 * @returns Whether to colour and whether to print the banner.
 */
export function chooseStyle(inputs: StyleInputs): OutputStyle {
  if (Option.isSome(inputs.forceColor)) {
    const forced = inputs.forceColor.value !== '0' && inputs.forceColor.value !== 'false'
    return { colour: forced, banner: forced || inputs.isTTY }
  }
  const allowed = Option.isNone(inputs.noColor)
  return { colour: allowed && inputs.isTTY && inputs.hasColors, banner: inputs.isTTY }
}

/**
 * Reads one variable that counts as set even when empty.
 *
 * @param name - The environment variable to read, such as NO_COLOR.
 * @returns Its value, or none when it is not set.
 */
function variable(name: string): Effect.Effect<Option.Option<string>> {
  return Config.option(Config.string(name)).pipe(Effect.orElseSucceed(Option.none))
}

/**
 * The style for standard output, read from the environment each time, so a
 * test can set it with a config provider.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { outputStyle } from './style.js'
 * 
 * Effect.runSync(outputStyle) // => { colour: false, banner: false } when piped
 * ```
 */
export const outputStyle: Effect.Effect<OutputStyle> = Effect.gen(
  /**
   * Reads the variables and asks Node about standard output.
   *
   * @returns The style.
   */
  function* () {
    const noColor = Option.filter(yield* variable('NO_COLOR'), isNonEmpty)
    const forceColor = yield* variable('FORCE_COLOR')
    const stdout = process.stdout
    const isTTY = stdout.isTTY === true
    const hasColors = isTTY && typeof stdout.hasColors === 'function' && stdout.hasColors()
    return chooseStyle({ noColor, forceColor, isTTY, hasColors })
  },
)

/**
 * Tells whether a string has any characters.
 *
 * @param value - The string.
 * @returns True when it is not empty.
 */
function isNonEmpty(value: string): boolean {
  return value.length > 0
}

/**
 * Colours text, or leaves it alone when colour is off. The stream check is
 * skipped because `outputStyle` has already made that decision.
 *
 * @param format - The colours and weights.
 * @param text - What to show in the format.
 * @param colour - Whether colour is on.
 * @returns The text, with colour codes when colour is on.
 */
function tint(format: Format, text: string, colour: boolean): string {
  return colour ? styleText(format, text, { validateStream: false }) : text
}

/**
 * Colours the status word at the start of a line. A line without one, such
 * as a detail line or a plan line, is left as it is.
 *
 * @example
 * ```ts
 * import { paint } from './style.js'
 *
 * paint('FAIL    T3 Code is not running.', false) // => 'FAIL    T3 Code is not running.'
 * ```
 * @param line - One line of output.
 * @param colour - Whether colour is on.
 * @returns The line, with its status word coloured when colour is on.
 */
export function paint(line: string, colour: boolean): string {
  if (!colour) return line
  for (const status of Object.keys(LABELS) as Array<Status>) {
    const label = LABELS[status]
    if (line.startsWith(label)) return tint(LABEL_FORMATS[status], label, true) + line.slice(label.length)
  }
  return line
}

/** The letters of the banner, four rows each, in the style of figlet's small font. */
const GLYPHS: Readonly<Record<string, ReadonlyArray<string>>> = {
  'T': [' _____ ', '|_   _|', '  | |  ', '  |_|  '],
  '3': [' ____ ', '|__ / ', ' |_ \\ ', '|___/ '],
  'L': [' _    ', '| |   ', '| |__ ', '|____|'],
  'I': [' ___ ', '|_ _|', ' | | ', '|___|'],
  'N': [' _  _ ', '| \\| |', '| .` |', '|_|\\_|'],
  'E': [' ___ ', '| __|', '| _| ', '|___|'],
  'A': ['   _   ', '  /_\\  ', ' / _ \\ ', '/_/ \\_\\'],
  'R': [' ___ ', '| _ \\', '|   /', '|_|_\\'],
  ' ': ['  ', '  ', '  ', '  '],
}

/**
 * Sets a word in the banner's letters.
 *
 * @param word - Letters that GLYPHS has.
 * @returns Four rows of ASCII.
 */
function wordArt(word: string): ReadonlyArray<string> {
  const rows = ['', '', '', '']
  for (const letter of word) {
    const glyph = GLYPHS[letter] ?? GLYPHS[' '] ?? []
    for (let row = 0; row < rows.length; row += 1) rows[row] += glyph[row] ?? ''
  }
  return rows
}

/**
 * The banner: "T3 LINEAR" in ASCII letters and a line under it. It is no
 * wider than 60 columns, so it fits an 80-column terminal.
 *
 * @example
 * ```ts
 * import { banner } from './style.js'
 *
 * for (const line of banner('0.2.0', false)) console.log(line)
 * ```
 * @param version - The program's version, shown under the letters.
 * @param colour - Whether colour is on.
 * @returns The banner's lines, a blank line last.
 */
export function banner(version: string, colour: boolean): ReadonlyArray<string> {
  const t3 = wordArt('T3')
  const linear = wordArt('LINEAR')
  const lines: Array<string> = []
  for (let row = 0; row < t3.length; row += 1) {
    lines.push(tint(['bold', 'cyan'], t3[row] ?? '', colour) + '   ' + tint(['bold', 'magenta'], linear[row] ?? '', colour))
  }
  lines.push(tint('dim', ' Linear agent sessions in T3 Code   worker v' + version, colour), '')
  return lines
}

/**
 * Prints the banner when standard output is a person's terminal, and nothing
 * otherwise.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { showBanner } from './style.js'
 *
 * Effect.runSync(showBanner('0.2.0'))
 * ```
 * @param version - The program's version.
 * @returns An effect that prints it.
 */
export function showBanner(version: string): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Decides the style and prints the lines.
     *
     * @returns Nothing.
     */
    function* () {
      const style = yield* outputStyle
      if (!style.banner) return
      for (const line of banner(version, style.colour)) yield* Console.log(line)
    },
  )
}

/**
 * Prints lines, colouring their status words when colour is on.
 *
 * @example
 * ```ts
 * import { Effect } from 'effect'
 * import { printLines } from './style.js'
 *
 * Effect.runSync(printLines(['OK      T3 Code is running.']))
 * ```
 * @param lines - The lines to print.
 * @returns An effect that prints them in order.
 */
export function printLines(lines: ReadonlyArray<string>): Effect.Effect<void> {
  return Effect.gen(
    /**
     * Decides the style once and prints every line.
     *
     * @returns Nothing.
     */
    function* () {
      const { colour } = yield* outputStyle
      for (const line of lines) yield* Console.log(paint(line, colour))
    },
  )
}
