/**
 * @file src/catalog.ts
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

import { Either } from 'effect'
import type { Capabilities, CapabilityModel, CapabilityOption, CapabilityProvider } from './capabilities.js'
import type { ModelsMode } from './environment.js'

/** The longest value or name the worker accepts for one select option. */
const MAX_TEXT_LENGTH = 256

/** The most model entries the worker accepts in one select. */
const MAX_ENTRIES = 100

/**
 * The eight effort names the worker knows, each with the name Linear shows. A
 * T3 effort value is offered only when it normalises to one of these.
 */
const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  persistent: 'Persistent',
}

/**
 * One choice in an ACP select option.
 *
 * @example
 * ```ts
 * import type { SelectChoice } from './catalog.js'
 *
 * const choice: SelectChoice = { value: 'codex/model-a', name: 'Codex - Model A' }
 * ```
 */
export interface SelectChoice {
  /** The value the worker sends back when the user picks this choice. */
  readonly value: string
  /** The text Linear shows. */
  readonly name: string
}

/**
 * A model's effort select: the T3 option it maps to and the values offered.
 *
 * @example
 * ```ts
 * import type { EffortSelect } from './catalog.js'
 *
 * const effort: EffortSelect = { optionId: 'effort', choices: [{ value: 'low', name: 'Low' }], current: 'low' }
 * ```
 */
export interface EffortSelect {
  /** The T3 option id, such as `reasoningEffort`; the ACP option id is always `effort`. */
  readonly optionId: string
  /** The values offered, each the raw T3 value with a readable name. */
  readonly choices: ReadonlyArray<SelectChoice>
  /** The value selected when the model is first chosen. */
  readonly current: string
}

/**
 * One model entry offered to the worker. A toggle entry is the same model with
 * one boolean option switched on.
 *
 * @example
 * ```ts
 * import type { CatalogEntry } from './catalog.js'
 *
 * const entry: CatalogEntry = { value: 'codex/model-a', name: 'Codex - Model A', providerInstanceId: 'codex', modelId: 'model-a', toggle: undefined, effort: undefined, favourite: true }
 * ```
 */
export interface CatalogEntry extends SelectChoice {
  /** The T3 provider instance that runs the model. */
  readonly providerInstanceId: string
  /** The T3 model id. */
  readonly modelId: string
  /** The boolean T3 option this entry switches on, if it is a toggle entry. */
  readonly toggle: string | undefined
  /** The model's effort select, if it has one the worker understands. */
  readonly effort: EffortSelect | undefined
  /** Whether the model is a favourite in T3; favourites are kept first. */
  readonly favourite: boolean
}

/**
 * An entry left out of the list, with the reason `doctor` reports.
 *
 * @example
 * ```ts
 * import type { DroppedEntry } from './catalog.js'
 *
 * const dropped: DroppedEntry = { value: 'codex/model-a', name: 'Codex - Model A', reason: 'duplicate value' }
 * ```
 */
export interface DroppedEntry extends SelectChoice {
  /** Why the entry was left out. */
  readonly reason: string
}

/**
 * The model list as the worker receives it, with what was left out.
 *
 * @example
 * ```ts
 * import type { Catalog } from './catalog.js'
 *
 * const empty: Catalog = { entries: [], dropped: [] }
 * ```
 */
export interface Catalog {
  /** The entries offered, favourites first, at most 100. */
  readonly entries: ReadonlyArray<CatalogEntry>
  /** The entries left out, in the order they were considered. */
  readonly dropped: ReadonlyArray<DroppedEntry>
}

/**
 * Turns an option id into words: `fastMode` becomes `Fast mode`, `ultracode`
 * becomes `Ultracode` and `reasoning-effort` becomes `Reasoning effort`.
 *
 * @example
 * ```ts
 * import { humanise } from './catalog.js'
 *
 * humanise('fastMode') // => 'Fast mode'
 * ```
 * @param id - The option id.
 * @returns The id as a capitalised phrase.
 */
export function humanise(id: string): string {
  const words = id
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[\s_-]+/)
    .filter(Boolean)
  const phrase = words.join(' ')
  return phrase.charAt(0).toUpperCase() + phrase.slice(1)
}

/**
 * Normalises an effort value the way the worker does: trimmed, lower case,
 * without spaces, hyphens or underscores.
 *
 * @example
 * ```ts
 * import { normaliseEffort } from './catalog.js'
 *
 * normaliseEffort(' X-High ') // => 'xhigh'
 * ```
 * @param value - The raw effort value.
 * @returns The normalised value.
 */
export function normaliseEffort(value: string): string {
  return value.trim().toLowerCase().replace(/[_\s-]+/g, '')
}

/**
 * Finds a choice by its exact value.
 *
 * @param choices - The choices to search.
 * @param value - The value to look for.
 * @returns The matching value, or undefined when no choice has it.
 */
function findChoice(choices: ReadonlyArray<SelectChoice>, value: string): string | undefined {
  for (const choice of choices) {
    if (choice.value === value) return choice.value
  }
  return undefined
}

/**
 * Finds a catalog entry by its value.
 *
 * @param catalog - The model list to search.
 * @param value - The entry value, `<providerInstanceId>/<modelId>` with an optional `+<toggle>`.
 * @returns The entry, or undefined when the list does not offer it.
 */
function findEntry(catalog: Catalog, value: string): CatalogEntry | undefined {
  for (const entry of catalog.entries) {
    if (entry.value === value) return entry
  }
  return undefined
}

/**
 * Tells whether an option id names the model's effort: the id, lower-cased,
 * contains `effort` or is exactly `thought_level`.
 *
 * @param id - The T3 option id.
 * @returns True for an effort option.
 */
function isEffortOption(id: string): boolean {
  const lower = id.toLowerCase()
  return lower.includes('effort') || lower === 'thought_level'
}

/**
 * Builds a model's effort select from its T3 options, offering only the values
 * the worker knows. The starting value is T3's default when it is offered,
 * otherwise the middle offered value.
 *
 * @example
 * ```ts
 * import { effortFor } from './catalog.js'
 *
 * effortFor({ id: 'm', options: [{ id: 'effort', values: ['low', 'high', 'ultrathink'], default: 'ultrathink' }] })?.current // => 'low'
 * ```
 * @param model - The T3 model.
 * @returns The effort select, or undefined when the model has no usable effort option.
 */
export function effortFor(model: CapabilityModel): EffortSelect | undefined {
  let option: CapabilityOption | undefined
  for (const candidate of model.options ?? []) {
    if (option === undefined && isEffortOption(candidate.id)) option = candidate
  }
  if (option === undefined) return undefined
  const seen = new Set<string>()
  const choices: Array<SelectChoice> = []
  for (const value of option.values ?? []) {
    if (typeof value !== 'string') continue
    const normal = normaliseEffort(value)
    const label = EFFORT_LABELS[normal]
    if (label === undefined || seen.has(normal)) continue
    seen.add(normal)
    choices.push({ value, name: label })
  }
  const middle = choices[Math.floor((choices.length - 1) / 2)]
  if (middle === undefined) return undefined
  const preferred = typeof option.default === 'string' ? findChoice(choices, option.default) : undefined
  return { optionId: option.id, choices, current: preferred ?? middle.value }
}

/**
 * Tells whether an option is a plain on/off toggle: its values are exactly
 * false and true, in either order.
 *
 * @param option - The T3 option.
 * @returns True for a toggle.
 */
function isToggle(option: CapabilityOption): boolean {
  const values = option.values ?? []
  return values.length === 2 && values.includes(false) && values.includes(true)
}

/**
 * Picks the models a provider contributes: every model in `all` mode,
 * otherwise its favourites, or its first model when it has none.
 *
 * @param provider - The provider instance.
 * @param mode - The list mode.
 * @returns The models to offer, in T3 order.
 */
function modelsToOffer(provider: CapabilityProvider, mode: ModelsMode): ReadonlyArray<CapabilityModel> {
  if (mode === 'all') return provider.models
  const favourites: Array<CapabilityModel> = []
  for (const model of provider.models) {
    if (model.favorite === true) favourites.push(model)
  }
  return favourites.length > 0 ? favourites : provider.models.slice(0, 1)
}

/**
 * Builds the entries for one model: the model itself, then one entry for each
 * toggle option switched on. Toggles are never combined.
 *
 * @param provider - The T3 provider instance whose id and display name prefix each entry; the id stands in for a missing display name.
 * @param model - The T3 model whose label and options shape the entries.
 * @returns The base entry followed by its toggle entries.
 */
function entriesForModel(provider: CapabilityProvider, model: CapabilityModel): ReadonlyArray<CatalogEntry> {
  const providerName = provider.displayName === undefined || provider.displayName === null || provider.displayName === '' ? provider.providerInstanceId : provider.displayName
  const base: CatalogEntry = {
    value: provider.providerInstanceId + '/' + model.id,
    name: providerName + ' - ' + (model.label ?? model.id),
    providerInstanceId: provider.providerInstanceId,
    modelId: model.id,
    toggle: undefined,
    effort: effortFor(model),
    favourite: model.favorite === true,
  }
  const entries = [base]
  for (const option of model.options ?? []) {
    if (!isToggle(option)) continue
    entries.push({ ...base, value: base.value + '+' + option.id, name: base.name + ' + ' + humanise(option.id), toggle: option.id })
  }
  return entries
}

/**
 * Builds the model list the worker is offered from T3's capabilities. Disabled
 * providers are skipped. Values must be unique and at most 256 characters;
 * longer names are shortened; at most 100 entries are kept, favourites first,
 * then the rest in T3 order. Everything left out is listed with its reason.
 *
 * @example
 * ```ts
 * import { buildCatalog } from './catalog.js'
 *
 * const catalog = buildCatalog({ providers: [{ providerInstanceId: 'codex', displayName: 'Codex', models: [{ id: 'a', favorite: true }] }] }, 'favorites')
 * catalog.entries[0]?.value // => 'codex/a'
 * ```
 * @param capabilities - The decoded `orchestrator_capabilities` answer.
 * @param mode - Whether to offer favourites or every model.
 * @returns The entries offered and those left out.
 */
export function buildCatalog(capabilities: Capabilities, mode: ModelsMode): Catalog {
  const candidates: Array<CatalogEntry> = []
  for (const provider of capabilities.providers) {
    if ((provider.constraints ?? []).length > 0) continue
    for (const model of modelsToOffer(provider, mode)) candidates.push(...entriesForModel(provider, model))
  }
  const favourites: Array<CatalogEntry> = []
  const others: Array<CatalogEntry> = []
  for (const entry of candidates) (entry.favourite ? favourites : others).push(entry)
  const ordered = [...favourites, ...others]
  const entries: Array<CatalogEntry> = []
  const dropped: Array<DroppedEntry> = []
  const values = new Set<string>()
  for (const entry of ordered) {
    const name = entry.name.length > MAX_TEXT_LENGTH ? entry.name.slice(0, MAX_TEXT_LENGTH) : entry.name
    if (entry.value.length > MAX_TEXT_LENGTH) dropped.push({ value: entry.value, name, reason: 'value longer than 256 characters' })
    else if (values.has(entry.value)) dropped.push({ value: entry.value, name, reason: 'duplicate value' })
    else if (entries.length >= MAX_ENTRIES) dropped.push({ value: entry.value, name, reason: 'over the 100-entry limit' })
    else {
      values.add(entry.value)
      entries.push({ ...entry, name })
    }
  }
  return { entries, dropped }
}

/**
 * What the user has selected in one session: a model entry value and, when
 * that model has one, an effort value.
 *
 * @example
 * ```ts
 * import type { Selection } from './catalog.js'
 *
 * const selection: Selection = { model: 'codex/a', effort: 'low' }
 * ```
 */
export interface Selection {
  /** The selected entry's value. */
  readonly model: string
  /** The selected raw effort value, when the model has an effort select. */
  readonly effort: string | undefined
}

/**
 * The starting selection: the first entry with its default effort.
 *
 * @example
 * ```ts
 * import { initialSelection } from './catalog.js'
 *
 * initialSelection({ entries: [], dropped: [] }) // => undefined
 * ```
 * @param catalog - The model list.
 * @returns The selection, or undefined when the list is empty.
 */
export function initialSelection(catalog: Catalog): Selection | undefined {
  const first = catalog.entries[0]
  return first === undefined ? undefined : { model: first.value, effort: first.effort?.current }
}

/**
 * An ACP select config option, in the shape the worker parses.
 *
 * @example
 * ```ts
 * import type { ConfigOption } from './catalog.js'
 *
 * const option: ConfigOption = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'codex/a', options: [] }
 * ```
 */
export interface ConfigOption {
  /** `model` or `effort`. */
  readonly id: string
  /** The label Linear shows. */
  readonly name: string
  /** `model` or `thought_level`, which is how the worker recognises the option. */
  readonly category: string
  /** Always `select`. */
  readonly type: 'select'
  /** The selected value. */
  readonly currentValue: string
  /** The choices. */
  readonly options: ReadonlyArray<SelectChoice>
}

/**
 * Builds the model select for a selection.
 *
 * @param catalog - The model list.
 * @param selection - The current selection.
 * @returns The model config option.
 */
function modelOption(catalog: Catalog, selection: Selection): ConfigOption {
  const choices: Array<SelectChoice> = []
  for (const entry of catalog.entries) choices.push({ value: entry.value, name: entry.name })
  return { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: selection.model, options: choices }
}

/**
 * Builds the effort select.
 *
 * @param choices - The efforts offered.
 * @param current - The selected effort value.
 * @returns The effort config option.
 */
function effortOption(choices: ReadonlyArray<SelectChoice>, current: string): ConfigOption {
  return { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: current, options: choices }
}

/**
 * Builds the full config option list for a selection. The model option is
 * always present; the effort option only when the selected model has one. The
 * worker reads the whole list after every change, so it is always sent whole.
 *
 * @example
 * ```ts
 * import { configOptions } from './catalog.js'
 *
 * configOptions({ entries: [], dropped: [] }, undefined) // => []
 * ```
 * @param catalog - The model list.
 * @param selection - The current selection, if any.
 * @returns The config options, empty when there are no models.
 */
export function configOptions(catalog: Catalog, selection: Selection | undefined): ReadonlyArray<ConfigOption> {
  if (selection === undefined) return []
  const options = [modelOption(catalog, selection)]
  const effort = findEntry(catalog, selection.model)?.effort
  if (effort !== undefined) options.push(effortOption(effort.choices, selection.effort ?? effort.current))
  return options
}

/**
 * Every effort that at least one offered model has, by the worker's names and
 * in the worker's order, from `none` to `persistent`.
 *
 * @example
 * ```ts
 * import { effortUnion } from './catalog.js'
 *
 * effortUnion({ entries: [], dropped: [] }) // => []
 * ```
 * @param catalog - The model list.
 * @returns The efforts, each with its normalised name as the value.
 */
export function effortUnion(catalog: Catalog): ReadonlyArray<SelectChoice> {
  const offered = new Set<string>()
  for (const entry of catalog.entries) {
    for (const choice of entry.effort?.choices ?? []) offered.add(normaliseEffort(choice.value))
  }
  const choices: Array<SelectChoice> = []
  for (const [value, name] of Object.entries(EFFORT_LABELS)) {
    if (offered.has(value)) choices.push({ value, name })
  }
  return choices
}

/**
 * Builds the config options for the model discovery answer. The worker copies
 * the effort list of that one answer to every model in Linear's picker, so the
 * effort option lists every effort any model has, even when the first model
 * has none. Linear's per-model effort list is therefore approximate: a model
 * can be offered an effort it does not have. Later changes are answered by
 * {@link configOptions}, with the selected model's own efforts.
 *
 * @example
 * ```ts
 * import { discoveryConfigOptions } from './catalog.js'
 *
 * discoveryConfigOptions({ entries: [], dropped: [] }, undefined) // => []
 * ```
 * @param catalog - The model list.
 * @param selection - The starting selection, if any.
 * @returns The config options, empty when there are no models.
 */
export function discoveryConfigOptions(catalog: Catalog, selection: Selection | undefined): ReadonlyArray<ConfigOption> {
  if (selection === undefined) return []
  const union = effortUnion(catalog)
  const middle = union[Math.floor((union.length - 1) / 2)]
  if (middle === undefined) return [modelOption(catalog, selection)]
  const own = findEntry(catalog, selection.model)?.effort
  const current = own === undefined ? middle.value : normaliseEffort(selection.effort ?? own.current)
  return [modelOption(catalog, selection), effortOption(union, current)]
}

/**
 * Finds the offered effort value matching what the worker sent, comparing
 * normalised values so that `X-High` matches `xhigh`.
 *
 * @param effort - The model's effort select.
 * @param value - The value the worker sent.
 * @returns The raw offered value, or undefined when it is not offered.
 */
function matchEffort(effort: EffortSelect, value: string): string | undefined {
  const exact = findChoice(effort.choices, value)
  if (exact !== undefined) return exact
  const normal = normaliseEffort(value)
  for (const choice of effort.choices) {
    if (normaliseEffort(choice.value) === normal) return choice.value
  }
  return undefined
}

/**
 * Applies a `session/set_config_option` change. Changing the model keeps the
 * effort when the new model offers it, otherwise uses the new model's default.
 *
 * @example
 * ```ts
 * import { applyConfigChange } from './catalog.js'
 *
 * applyConfigChange({ entries: [], dropped: [] }, { model: 'x', effort: undefined }, 'colour', 'red')._tag // => 'Left'
 * ```
 * @param catalog - The model list.
 * @param selection - The current selection.
 * @param configId - The option being changed, `model` or `effort`.
 * @param value - The new value.
 * @returns The new selection, or a plain sentence saying why the change is not possible.
 */
export function applyConfigChange(catalog: Catalog, selection: Selection, configId: string, value: string): Either.Either<Selection, string> {
  if (configId === 'model') {
    const entry = findEntry(catalog, value)
    if (entry === undefined) return Either.left('The model ' + value + ' is not offered by T3 Code.')
    const kept = selection.effort === undefined || entry.effort === undefined ? undefined : matchEffort(entry.effort, selection.effort)
    return Either.right({ model: entry.value, effort: entry.effort === undefined ? undefined : (kept ?? entry.effort.current) })
  }
  if (configId === 'effort') {
    const effort = findEntry(catalog, selection.model)?.effort
    if (effort === undefined) return Either.left('The selected model has no effort setting.')
    const matched = matchEffort(effort, value)
    if (matched === undefined) return Either.left('The effort ' + value + ' is not offered for the selected model.')
    return Either.right({ model: selection.model, effort: matched })
  }
  return Either.left('There is no setting called ' + configId + '.')
}

/**
 * A model choice in the form T3's thread tools take: the provider instance,
 * the model, and the options as `{ id, value }` pairs.
 *
 * @example
 * ```ts
 * import type { ThreadModel } from './catalog.js'
 *
 * const model: ThreadModel = { instanceId: 'codex', model: 'model-a', options: [{ id: 'effort', value: 'high' }] }
 * ```
 */
export interface ThreadModel {
  /** The T3 provider instance. */
  readonly instanceId: string
  /** The T3 model id. */
  readonly model: string
  /** The effort, under its T3 option id, and a toggle switched on, if the entry has them. */
  readonly options: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>
}

/**
 * Turns a selection into the model choice T3's thread tools take: the effort
 * goes back under the model's own T3 option id, and a toggle entry switches
 * its boolean option on.
 *
 * @example
 * ```ts
 * import { threadModelFor } from './catalog.js'
 *
 * threadModelFor({ entries: [], dropped: [] }, { model: 'codex/a', effort: undefined }) // => undefined
 * ```
 * @param catalog - The model list.
 * @param selection - The current selection.
 * @returns The model choice, or undefined when the list does not offer the selected entry.
 */
export function threadModelFor(catalog: Catalog, selection: Selection): ThreadModel | undefined {
  const entry = findEntry(catalog, selection.model)
  if (entry === undefined) return undefined
  const options: Array<{ readonly id: string; readonly value: string | boolean }> = []
  if (entry.effort !== undefined) options.push({ id: entry.effort.optionId, value: selection.effort ?? entry.effort.current })
  if (entry.toggle !== undefined) options.push({ id: entry.toggle, value: true })
  return { instanceId: entry.providerInstanceId, model: entry.modelId, options }
}

/**
 * Reads the option values of a thread's model, whichever form T3 sent them in.
 *
 * @param options - The options as an array of pairs, a record, or nothing.
 * @returns The values by option id.
 */
function optionMap(options: ReadonlyArray<{ readonly id: string; readonly value: unknown }> | Readonly<Record<string, unknown>> | null | undefined): ReadonlyMap<string, unknown> {
  const values = new Map<string, unknown>()
  if (options === null || options === undefined) return values
  if (Array.isArray(options)) {
    for (const option of options as ReadonlyArray<{ readonly id: string; readonly value: unknown }>) values.set(option.id, option.value)
    return values
  }
  for (const [id, value] of Object.entries(options)) values.set(id, value)
  return values
}

/**
 * Finds the selection that matches a thread's current model, so a resumed
 * session shows what the thread runs on. A toggle entry is chosen when its
 * option is switched on; the effort is kept when the entry offers it.
 *
 * @example
 * ```ts
 * import { selectionForThreadModel } from './catalog.js'
 *
 * selectionForThreadModel({ entries: [], dropped: [] }, { instanceId: 'codex', model: 'a' }) // => undefined
 * ```
 * @param catalog - The model list.
 * @param model - The thread's model as T3 reads it back.
 * @param model.instanceId - The provider instance.
 * @param model.model - The model id.
 * @param model.options - The option values, as pairs or a record.
 * @returns The selection, or undefined when the list does not offer that model.
 */
export function selectionForThreadModel(
  catalog: Catalog,
  model: {
    readonly instanceId: string
    readonly model: string
    readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }> | Readonly<Record<string, unknown>> | null | undefined
  },
): Selection | undefined {
  const values = optionMap(model.options)
  let chosen: CatalogEntry | undefined
  for (const entry of catalog.entries) {
    if (entry.providerInstanceId !== model.instanceId || entry.modelId !== model.model) continue
    if (entry.toggle === undefined) chosen ??= entry
    else if (values.get(entry.toggle) === true) {
      chosen = entry
      break
    }
  }
  if (chosen === undefined) return undefined
  if (chosen.effort === undefined) return { model: chosen.value, effort: undefined }
  const raw = values.get(chosen.effort.optionId)
  const effort = typeof raw === 'string' ? matchEffort(chosen.effort, raw) : undefined
  return { model: chosen.value, effort: effort ?? chosen.effort.current }
}
