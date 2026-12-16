/**
 * @file tests/src/catalog.spec.ts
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
import { Either, Schema } from 'effect'
import { Capabilities } from '../../src/capabilities.js'
import {
  applyConfigChange,
  buildCatalog,
  configOptions,
  discoveryConfigOptions,
  effortFor,
  effortUnion,
  humanise,
  initialSelection,
  normaliseEffort,
  selectionForThreadModel,
  threadModelFor,
} from '../../src/catalog.js'
import { capabilities } from '../support/fixtures.js'

const decoded = Schema.decodeUnknownSync(Capabilities)(capabilities)

describe('humanise', () => {
  it('turns option ids into capitalised phrases', () => {
    expect(humanise('fastMode')).toBe('Fast mode')
    expect(humanise('ultracode')).toBe('Ultracode')
    expect(humanise('reasoning-effort')).toBe('Reasoning effort')
    expect(humanise('thought_level')).toBe('Thought level')
  })
})

describe('normaliseEffort', () => {
  it('normalises the way the worker does', () => {
    expect(normaliseEffort(' X-High ')).toBe('xhigh')
    expect(normaliseEffort('extra_high')).toBe('extrahigh')
    expect(normaliseEffort('Medium')).toBe('medium')
  })
})

describe('effortFor', () => {
  it('offers only the values the worker knows and starts at the T3 default', () => {
    const effort = effortFor({ id: 'm', options: [{ id: 'reasoningEffort', values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], default: 'medium' }] })
    expect(effort?.optionId).toBe('reasoningEffort')
    expect(effort?.choices.map((choice) => choice.value)).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'persistent'])
    expect(effort?.choices.find((choice) => choice.value === 'xhigh')?.name).toBe('Extra high')
    expect(effort?.current).toBe('medium')
  })

  it('starts at the middle offered value when the default is not offered', () => {
    expect(effortFor({ id: 'm', options: [{ id: 'effort', values: ['low', 'medium', 'high', 'ultrathink'], default: 'ultrathink' }] })?.current).toBe('medium')
    expect(effortFor({ id: 'm', options: [{ id: 'effort', values: ['low', 'medium', 'high', 'max'] }] })?.current).toBe('medium')
    expect(effortFor({ id: 'm', options: [{ id: 'effort', values: ['high'] }] })?.current).toBe('high')
  })

  it('recognises thought_level and any id containing effort, keeping the raw value', () => {
    expect(effortFor({ id: 'm', options: [{ id: 'thought_level', values: ['low'] }] })?.optionId).toBe('thought_level')
    const effort = effortFor({ id: 'm', options: [{ id: 'reasoning-effort', values: ['auto', 'None', 'Minimal', 'X-High', 'xhigh'] }] })
    expect(effort?.choices).toEqual([
      { value: 'None', name: 'None' },
      { value: 'Minimal', name: 'Minimal' },
      { value: 'X-High', name: 'Extra high' },
    ])
  })

  it('gives nothing when the model has no usable effort option', () => {
    expect(effortFor({ id: 'm' })).toBeUndefined()
    expect(effortFor({ id: 'm', options: [{ id: 'serviceTier', values: ['default'] }] })).toBeUndefined()
    expect(effortFor({ id: 'm', options: [{ id: 'effort', values: ['auto', 'ultra', true] }] })).toBeUndefined()
    expect(effortFor({ id: 'm', options: [{ id: 'effort' }] })).toBeUndefined()
  })
})

describe('buildCatalog', () => {
  it('offers favourites, a first model for providers without one, and toggle entries', () => {
    const catalog = buildCatalog(decoded, 'favorites')
    expect(catalog.entries.map((entry) => [entry.value, entry.name])).toEqual([
      ['alpha/alpha-large', 'Alpha - alpha-large'],
      ['beta/beta-one', 'Beta - Beta One'],
      ['beta/beta-one+turboMode', 'Beta - Beta One + Turbo mode'],
      ['beta/beta-one+ultracode', 'Beta - Beta One + Ultracode'],
      ['gamma/gamma-default', 'Gamma - Gamma Default'],
    ])
    expect(catalog.dropped).toEqual([])
    expect(catalog.entries[2]?.toggle).toBe('turboMode')
    expect(catalog.entries[2]?.effort?.optionId).toBe('effort')
  })

  it('skips providers with constraints', () => {
    const catalog = buildCatalog(decoded, 'all')
    expect(catalog.entries.some((entry) => entry.providerInstanceId === 'delta')).toBe(false)
  })

  it('offers every model in all mode, favourites first and the rest in T3 order', () => {
    const catalog = buildCatalog(decoded, 'all')
    expect(catalog.entries.map((entry) => entry.value)).toEqual([
      'alpha/alpha-large',
      'beta/beta-one',
      'beta/beta-one+turboMode',
      'beta/beta-one+ultracode',
      'alpha/alpha-small',
      'beta/beta-two',
      'gamma/gamma-default',
    ])
  })

  it('keeps values unique and within the worker limits, reporting what it leaves out', () => {
    const longId = 'm'.repeat(300)
    const longLabel = 'L'.repeat(300)
    const many = Array.from({ length: 105 }, (_, index) => ({ id: `model-${index}` }))
    const catalog = buildCatalog(
      {
        providers: [
          { providerInstanceId: 'p', displayName: 'P', models: [{ id: 'dup', favorite: true }, { id: 'dup' }, { id: longId }, { id: 'long-name', label: longLabel }, ...many] },
        ],
      },
      'all',
    )
    expect(catalog.entries).toHaveLength(100)
    expect(catalog.entries.find((entry) => entry.value === 'p/long-name')?.name).toHaveLength(256)
    expect(catalog.dropped.map((entry) => entry.reason)).toEqual([
      'duplicate value',
      'value longer than 256 characters',
      ...Array.from({ length: 7 }, () => 'over the 100-entry limit'),
    ])
  })

  it('gives an empty list when nothing can run', () => {
    expect(buildCatalog({ providers: [] }, 'favorites')).toEqual({ entries: [], dropped: [] })
    expect(buildCatalog({ providers: [{ providerInstanceId: 'p', displayName: 'P', models: [] }] }, 'favorites').entries).toEqual([])
  })
})

describe('config options', () => {
  const catalog = buildCatalog(decoded, 'all')
  const selection = initialSelection(catalog)

  it('starts on the first entry with its default effort', () => {
    expect(selection).toEqual({ model: 'alpha/alpha-large', effort: 'low' })
    expect(initialSelection({ entries: [], dropped: [] })).toBeUndefined()
  })

  it('lists the model option always and the effort option in the shape the worker parses', () => {
    const options = configOptions(catalog, selection)
    expect(options.map((option) => [option.id, option.category, option.type, option.currentValue])).toEqual([
      ['model', 'model', 'select', 'alpha/alpha-large'],
      ['effort', 'thought_level', 'select', 'low'],
    ])
    expect(options[0]?.options).toHaveLength(catalog.entries.length)
    expect(configOptions(catalog, undefined)).toEqual([])
  })

  it('leaves the effort option out for a model without one', () => {
    const noEffort = buildCatalog({ providers: [{ providerInstanceId: 'p', displayName: 'P', models: [{ id: 'plain' }] }] }, 'all')
    expect(configOptions(noEffort, initialSelection(noEffort)).map((option) => option.id)).toEqual(['model'])
  })

  it('keeps the effort across a model change when the new model offers it', () => {
    const start = { model: 'alpha/alpha-large', effort: 'medium' }
    expect(applyConfigChange(catalog, start, 'model', 'beta/beta-two')).toEqual(Either.right({ model: 'beta/beta-two', effort: 'high' }))
    expect(applyConfigChange(catalog, start, 'model', 'alpha/alpha-small')).toEqual(Either.right({ model: 'alpha/alpha-small', effort: 'medium' }))
    expect(applyConfigChange(catalog, { model: 'beta/beta-one', effort: undefined }, 'model', 'gamma/gamma-default')).toEqual(
      Either.right({ model: 'gamma/gamma-default', effort: 'high' }),
    )
  })

  it('changes the effort by raw or normalised value and refuses what is not offered', () => {
    const start = { model: 'alpha/alpha-large', effort: 'low' }
    expect(applyConfigChange(catalog, start, 'effort', 'xhigh')).toEqual(Either.right({ model: 'alpha/alpha-large', effort: 'xhigh' }))
    expect(applyConfigChange(catalog, start, 'effort', 'X-High')).toEqual(Either.right({ model: 'alpha/alpha-large', effort: 'xhigh' }))
    expect(Either.isLeft(applyConfigChange(catalog, start, 'effort', 'ultra'))).toBe(true)
    expect(Either.isLeft(applyConfigChange(catalog, start, 'model', 'nobody/nothing'))).toBe(true)
    expect(Either.isLeft(applyConfigChange(catalog, start, 'mode', 'x'))).toBe(true)
    const noEffort = buildCatalog({ providers: [{ providerInstanceId: 'p', displayName: 'P', models: [{ id: 'plain' }] }] }, 'all')
    expect(applyConfigChange(noEffort, { model: 'p/plain', effort: undefined }, 'effort', 'low')).toEqual(Either.left('The selected model has no effort setting.'))
    expect(applyConfigChange(noEffort, { model: 'p/plain', effort: undefined }, 'model', 'p/plain')).toEqual(Either.right({ model: 'p/plain', effort: undefined }))
  })
})

describe('provider names', () => {
  it('accepts a provider whose display name is null and names its entries by the instance id', () => {
    const withNull = Schema.decodeUnknownSync(Capabilities)({
      providers: [
        { providerInstanceId: 'nameless', displayName: null, models: [{ id: 'one', favorite: true }] },
        { providerInstanceId: 'unnamed', models: [{ id: 'two', label: 'Two' }] },
        { providerInstanceId: 'blank', displayName: '', models: [{ id: 'three' }] },
        { providerInstanceId: 'off', displayName: null, constraints: ['Provider instance is disabled.'], models: [{ id: 'four' }] },
      ],
    })
    expect(buildCatalog(withNull, 'favorites').entries.map((entry) => entry.name)).toStrictEqual(['nameless - one', 'unnamed - Two', 'blank - three'])
  })
})

describe('discovery config options', () => {
  const mixed = buildCatalog(Schema.decodeUnknownSync(Capabilities)({
    providers: [
      { providerInstanceId: 'plain', displayName: 'Plain', models: [{ id: 'p', favorite: true }] },
      { providerInstanceId: 'deep', displayName: 'Deep', models: [{ id: 'd', favorite: true, options: [{ id: 'effort', values: ['Low', 'X-High'], default: 'X-High' }] }] },
      { providerInstanceId: 'wide', displayName: 'Wide', models: [{ id: 'w', favorite: true, options: [{ id: 'thought_level', values: ['none', 'medium', 'persistent'] }] }] },
    ],
  }), 'favorites')

  it('lists every effort any model has, by the worker\'s names and in its order', () => {
    expect(effortUnion(mixed)).toStrictEqual([
      { value: 'none', name: 'None' },
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'xhigh', name: 'Extra high' },
      { value: 'persistent', name: 'Persistent' },
    ])
    expect(effortUnion({ entries: [], dropped: [] })).toStrictEqual([])
  })

  it('offers the union even when the first model has no effort, starting in its middle', () => {
    const options = discoveryConfigOptions(mixed, initialSelection(mixed))
    expect(options.map((option) => [option.id, option.category, option.currentValue])).toStrictEqual([
      ['model', 'model', 'plain/p'],
      ['effort', 'thought_level', 'medium'],
    ])
    // A later change answers with the selected model's own efforts only.
    expect(configOptions(mixed, initialSelection(mixed)).map((option) => option.id)).toStrictEqual(['model'])
  })

  it('starts on the selected model\'s own effort, by its worker name', () => {
    const options = discoveryConfigOptions(mixed, { model: 'deep/d', effort: 'X-High' })
    expect(options[1]?.currentValue).toBe('xhigh')
    expect(discoveryConfigOptions(mixed, { model: 'deep/d', effort: undefined })[1]?.currentValue).toBe('xhigh')
  })

  it('sends only the model option when no model has an effort, and nothing without models', () => {
    const plain = buildCatalog({ providers: [{ providerInstanceId: 'plain', displayName: 'Plain', models: [{ id: 'p' }] }] }, 'all')
    expect(discoveryConfigOptions(plain, initialSelection(plain)).map((option) => option.id)).toStrictEqual(['model'])
    expect(discoveryConfigOptions(plain, undefined)).toStrictEqual([])
  })
})

describe('thread models', () => {
  const catalog = buildCatalog(decoded, 'favorites')
  const plain = buildCatalog({ providers: [{ providerInstanceId: 'plain', displayName: 'Plain', models: [{ id: 'p' }] }] }, 'all')

  it('turns a selection into the model choice T3 takes', () => {
    expect(threadModelFor(catalog, { model: 'beta/beta-one+turboMode', effort: 'high' })).toStrictEqual({
      instanceId: 'beta',
      model: 'beta-one',
      options: [{ id: 'effort', value: 'high' }, { id: 'turboMode', value: true }],
    })
    expect(threadModelFor(catalog, { model: 'alpha/alpha-large', effort: undefined })).toStrictEqual({
      instanceId: 'alpha',
      model: 'alpha-large',
      options: [{ id: 'reasoningEffort', value: 'low' }],
    })
    expect(threadModelFor(plain, { model: 'plain/p', effort: undefined })).toStrictEqual({ instanceId: 'plain', model: 'p', options: [] })
    expect(threadModelFor(catalog, { model: 'missing/m', effort: undefined })).toBeUndefined()
  })

  it('finds the selection a thread runs on, whichever form its options take', () => {
    expect(selectionForThreadModel(catalog, { instanceId: 'beta', model: 'beta-one', options: [{ id: 'effort', value: 'max' }, { id: 'ultracode', value: true }] }))
      .toStrictEqual({ model: 'beta/beta-one+ultracode', effort: 'max' })
    expect(selectionForThreadModel(catalog, { instanceId: 'beta', model: 'beta-one', options: { effort: 'high', turboMode: false } }))
      .toStrictEqual({ model: 'beta/beta-one', effort: 'high' })
    expect(selectionForThreadModel(catalog, { instanceId: 'beta', model: 'beta-one', options: { effort: 7 } }))
      .toStrictEqual({ model: 'beta/beta-one', effort: 'medium' })
    expect(selectionForThreadModel(catalog, { instanceId: 'gamma', model: 'gamma-default', options: null }))
      .toStrictEqual({ model: 'gamma/gamma-default', effort: 'high' })
    expect(selectionForThreadModel(catalog, { instanceId: 'alpha', model: 'alpha-large' })).toStrictEqual({ model: 'alpha/alpha-large', effort: 'low' })
    expect(selectionForThreadModel(plain, { instanceId: 'plain', model: 'p', options: [] })).toStrictEqual({ model: 'plain/p', effort: undefined })
    expect(selectionForThreadModel(catalog, { instanceId: 'alpha', model: 'unknown' })).toBeUndefined()
  })
})
