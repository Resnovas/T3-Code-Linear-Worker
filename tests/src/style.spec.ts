/**
 * @file tests/src/style.spec.ts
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

import { afterEach, describe, expect, it, vi } from '@effect/vitest'
import { ConfigProvider, Effect, Option } from 'effect'
import { stripVTControlCharacters } from 'node:util'
import { banner, chooseStyle, outputStyle, paint, printLines, showBanner } from '../../src/style.js'

const withVariables = (entries: ReadonlyArray<readonly [string, string]>) => Effect.withConfigProvider(ConfigProvider.fromMap(new Map(entries)))

const ESCAPE = '\u001B['

/** Collects what is printed through the console. */
const captureConsole = () => {
  const printed: Array<string> = []
  vi.spyOn(console, 'log').mockImplementation((...values: Array<unknown>) => void printed.push(values.map(String).join(' ')))
  return printed
}

/** The descriptors of standard output that a test replaces, to put back afterwards. */
const saved = new Map<string, PropertyDescriptor | undefined>()

/** Makes standard output look like a terminal, or not, for one test. */
const pretendTerminal = (isTTY: boolean, hasColors: boolean) => {
  for (const [key, value] of [['isTTY', isTTY], ['hasColors', () => hasColors]] as const) {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(process.stdout, key))
    Object.defineProperty(process.stdout, key, { configurable: true, writable: true, value })
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const [key, descriptor] of saved) {
    if (descriptor === undefined) Reflect.deleteProperty(process.stdout, key)
    else Object.defineProperty(process.stdout, key, descriptor)
  }
  saved.clear()
})

describe('chooseStyle', () => {
  const none = Option.none<string>()

  it('colours a terminal that shows colour and prints the banner there', () => {
    expect(chooseStyle({ noColor: none, forceColor: none, isTTY: true, hasColors: true })).toEqual({ colour: true, banner: true })
  })

  it('keeps a terminal without colour plain but still prints the banner', () => {
    expect(chooseStyle({ noColor: none, forceColor: none, isTTY: true, hasColors: false })).toEqual({ colour: false, banner: true })
  })

  it('keeps output into a pipe plain and leaves the banner out', () => {
    expect(chooseStyle({ noColor: none, forceColor: none, isTTY: false, hasColors: false })).toEqual({ colour: false, banner: false })
  })

  it('turns colour off for NO_COLOR, even in a terminal that shows it', () => {
    expect(chooseStyle({ noColor: Option.some('1'), forceColor: none, isTTY: true, hasColors: true })).toEqual({ colour: false, banner: true })
  })

  it('lets FORCE_COLOR win over NO_COLOR and a pipe, banner included', () => {
    expect(chooseStyle({ noColor: Option.some('1'), forceColor: Option.some('1'), isTTY: false, hasColors: false })).toEqual({ colour: true, banner: true })
  })

  it('turns colour off for FORCE_COLOR 0 or false, keeping the banner in a terminal', () => {
    expect(chooseStyle({ noColor: none, forceColor: Option.some('0'), isTTY: true, hasColors: true })).toEqual({ colour: false, banner: true })
    expect(chooseStyle({ noColor: none, forceColor: Option.some('false'), isTTY: false, hasColors: false })).toEqual({ colour: false, banner: false })
  })
})

describe('outputStyle', () => {
  it.effect('reads the variables through the config provider', () =>
    Effect.gen(function* () {
      pretendTerminal(false, false)
      expect(yield* outputStyle.pipe(withVariables([['FORCE_COLOR', '1']]))).toEqual({ colour: true, banner: true })
      expect(yield* outputStyle.pipe(withVariables([]))).toEqual({ colour: false, banner: false })
    }))

  it.effect('asks standard output whether it shows colour, and ignores an empty NO_COLOR', () =>
    Effect.gen(function* () {
      pretendTerminal(true, true)
      expect(yield* outputStyle.pipe(withVariables([['NO_COLOR', '']]))).toEqual({ colour: true, banner: true })
      expect(yield* outputStyle.pipe(withVariables([['NO_COLOR', '1']]))).toEqual({ colour: false, banner: true })
      pretendTerminal(true, false)
      expect(yield* outputStyle.pipe(withVariables([]))).toEqual({ colour: false, banner: true })
    }))
})

describe('paint', () => {
  it('colours only the status word and keeps the text', () => {
    for (const line of ['OK      fine', 'WARNING careful', 'FAIL    broken', 'INFO    note']) {
      const painted = paint(line, true)
      expect(painted.startsWith(ESCAPE)).toBe(true)
      expect(stripVTControlCharacters(painted)).toBe(line)
    }
  })

  it('leaves lines without a status word, and every line when colour is off, as they are', () => {
    expect(paint('          /home/you/code', true)).toBe('          /home/you/code')
    expect(paint('FAIL    broken', false)).toBe('FAIL    broken')
  })
})

describe('banner', () => {
  it('spells T3 LINEAR in ASCII that fits an 80-column terminal, with the version under it', () => {
    const lines = banner('1.2.3', false)
    expect(lines).toHaveLength(6)
    expect(lines.at(-1)).toBe('')
    expect(lines[4]).toContain('worker v1.2.3')
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(60)
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true)
    }
  })

  it('colours the letters without changing them', () => {
    const plain = banner('1.2.3', false)
    const coloured = banner('1.2.3', true)
    expect(coloured[0]?.includes(ESCAPE)).toBe(true)
    expect(coloured.map((line) => stripVTControlCharacters(line))).toEqual(plain)
  })
})

describe('printing', () => {
  it.effect('prints the banner and coloured lines when colour is forced', () =>
    Effect.gen(function* () {
      const printed = captureConsole()
      yield* showBanner('1.2.3').pipe(withVariables([['FORCE_COLOR', '1']]))
      yield* printLines(['OK      fine']).pipe(withVariables([['FORCE_COLOR', '1']]))
      expect(printed).toHaveLength(7)
      expect(printed.at(-1)?.startsWith(ESCAPE)).toBe(true)
      expect(stripVTControlCharacters(printed.join('\n'))).toContain('worker v1.2.3')
    }))

  it.effect('prints no banner and plain lines into a pipe', () =>
    Effect.gen(function* () {
      pretendTerminal(false, false)
      const printed = captureConsole()
      yield* showBanner('1.2.3').pipe(withVariables([]))
      yield* printLines(['OK      fine']).pipe(withVariables([]))
      expect(printed).toEqual(['OK      fine'])
    }))
})
