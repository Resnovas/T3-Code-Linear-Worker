/**
 * @file tests/src/version-actions.spec.ts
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
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// scripts/version-actions.mjs is how Nx release reads and writes this
// package's version (nx.json, release.version.versionActions). These tests
// drive it through a small in-memory stand-in for Nx's file tree.

interface Tree {
  readonly root: string
  read(path: string, encoding: 'utf-8'): string | null
  write(path: string, content: string): void
  exists(path: string): boolean
}

interface Actions {
  readonly excludeManifestsFromFormatting: boolean
  init(tree: Tree): Promise<void>
  readCurrentVersionFromSourceManifest(tree: Tree): Promise<{ currentVersion: string; manifestPath: string }>
  readCurrentVersionFromRegistry(tree: Tree): Promise<{ currentVersion: string | null; logText: string }>
  readCurrentVersionOfDependency(): Promise<{ currentVersion: null; dependencyCollection: null }>
  updateProjectVersion(tree: Tree, version: string): Promise<Array<string>>
  updateProjectDependencies(tree: Tree, graph: unknown, dependencies: Record<string, string>): Promise<Array<string>>
}

type ActionsClass = new (group: unknown, node: unknown, config: unknown) => Actions

const root = join(import.meta.dirname, '..', '..')

const load = async (): Promise<ActionsClass> => {
  // A computed URL, because the script is plain JavaScript without types.
  const module = (await import(pathToFileURL(join(root, 'scripts', 'version-actions.mjs')).href)) as { default: ActionsClass }
  return module.default
}

const fakeTree = (files: Record<string, string>): Tree => ({
  root: '/workspace',
  read: (path) => files[path] ?? null,
  write: (path, content) => {
    files[path] = content
  },
  exists: (path) => path in files,
})

const create = async (): Promise<Actions> => {
  const Actions = await load()
  return new Actions({ name: '__default__' }, { name: 'pkg', type: 'lib', data: { root: '.' } }, { manifestRootsToUpdate: [], preserveLocalDependencyProtocols: false })
}

const manifest = `{\n  "name": "@scope/pkg",\n  "version": "0.0.0",\n  "bin": {\n    "pkg": "./dist/bin.js"\n  }\n}\n`

describe('the Nx release version actions', () => {
  it('reads the version from package.json', async () => {
    const actions = await create()
    await expect(actions.readCurrentVersionFromSourceManifest(fakeTree({ 'package.json': manifest }))).resolves.toEqual({
      currentVersion: '0.0.0',
      manifestPath: 'package.json',
    })
  })

  it('stops when package.json has no version or is missing', async () => {
    const actions = await create()
    await expect(actions.readCurrentVersionFromSourceManifest(fakeTree({ 'package.json': '{ "name": "x" }' }))).rejects.toThrow('no version field')
    await expect(actions.readCurrentVersionFromSourceManifest(fakeTree({}))).rejects.toThrow('cannot find package.json')
  })

  it('needs a package name to look the version up on npm', async () => {
    const actions = await create()
    await expect(actions.readCurrentVersionFromRegistry(fakeTree({ 'package.json': '{ "version": "1.0.0" }' }))).rejects.toThrow('no name')
  })

  it('writes only the new version and keeps the layout', async () => {
    const actions = await create()
    const files = { 'package.json': manifest }
    const tree = fakeTree(files)
    await actions.init(tree)
    await expect(actions.updateProjectVersion(tree, '0.1.0')).resolves.toEqual(['New version 0.1.0 written to manifest: package.json'])
    expect(files['package.json']).toBe(manifest.replace('"0.0.0"', '"0.1.0"'))
    expect(actions.excludeManifestsFromFormatting).toBe(true)
  })

  it("keeps this repository's own package.json byte for byte apart from the version", () => {
    const text = readFileSync(join(root, 'package.json'), 'utf8')
    expect(`${JSON.stringify(JSON.parse(text), null, 2)}\n`).toBe(text)
  })

  it('has no other packages to keep in step', async () => {
    const actions = await create()
    const tree = fakeTree({ 'package.json': manifest })
    await expect(actions.readCurrentVersionOfDependency()).resolves.toEqual({ currentVersion: null, dependencyCollection: null })
    await expect(actions.updateProjectDependencies(tree, {}, {})).resolves.toEqual([])
    await expect(actions.updateProjectDependencies(tree, {}, { other: '1.0.0' })).rejects.toThrow('handles one package')
  })
})
