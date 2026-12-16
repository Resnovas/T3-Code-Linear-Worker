/**
 * @file scripts/version-actions.mjs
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

// How Nx release reads and writes this package's version. nx.json names this
// file in release.version.versionActions. Nx's usual choice, @nx/js, pulls in
// Babel and a dependency whose licence the house dependency review does not
// allow, and this repository is one package with no packages of its own to
// keep in step, so this does the little it needs: the version field of
// package.json.

import { VersionActions } from 'nx/release'
import { join } from 'node:path'
import { npm } from './package-tools.mjs'

/**
 * Reads the package.json at this path in Nx's file tree.
 *
 * @param {import('nx/src/generators/tree').Tree} tree Nx's view of the files.
 * @param {string} path The manifest's path from the workspace root.
 * @returns {Record<string, unknown>} The parsed manifest.
 */
const readManifest = (tree, path) => {
  const text = tree.read(path, 'utf-8')
  if (text === null) throw new Error(`Nx release cannot find ${path}.`)
  return JSON.parse(text)
}

export default class PackageVersionActions extends VersionActions {
  validManifestFilenames = ['package.json']
  // Nx would otherwise run Prettier over package.json after writing it.
  excludeManifestsFromFormatting = true

  /**
   * The version in the project's package.json.
   *
   * @param {import('nx/src/generators/tree').Tree} tree Nx's view of the files.
   * @returns {Promise<{ currentVersion: string, manifestPath: string }>} The version and where it was read.
   */
  async readCurrentVersionFromSourceManifest(tree) {
    const manifestPath = join(this.projectGraphNode.data.root, 'package.json')
    const { version } = readManifest(tree, manifestPath)
    if (typeof version !== 'string') throw new Error(`${manifestPath} has no version field for Nx release to read.`)
    return { currentVersion: version, manifestPath }
  }

  /**
   * The latest version on npm, or null when npm has none (as before the first
   * release). Used only when nx.json resolves the current version from the
   * registry; it resolves it from git tags.
   *
   * @param {import('nx/src/generators/tree').Tree} tree Nx's view of the files.
   * @returns {Promise<{ currentVersion: string | null, logText: string }>} The version, and where it came from.
   */
  async readCurrentVersionFromRegistry(tree) {
    const { name } = readManifest(tree, join(this.projectGraphNode.data.root, 'package.json'))
    if (typeof name !== 'string') throw new Error('package.json has no name for Nx release to look up.')
    let currentVersion = null
    try {
      currentVersion = npm(['view', name, 'version'], tree.root).trim() || null
    } catch {
      // Not on npm yet, or npm unreachable: Nx then falls back as configured.
    }
    return { currentVersion, logText: 'the npm registry' }
  }

  /**
   * No other project in this workspace is a dependency, so there is never a
   * version of one to read.
   *
   * @returns {Promise<{ currentVersion: null, dependencyCollection: null }>} Always nothing.
   */
  async readCurrentVersionOfDependency() {
    return { currentVersion: null, dependencyCollection: null }
  }

  /**
   * Writes the new version into each manifest Nx asks to update, keeping the
   * rest of the file and its two-space layout as they are.
   *
   * @param {import('nx/src/generators/tree').Tree} tree Nx's view of the files.
   * @param {string} newVersion The version to write.
   * @returns {Promise<string[]>} One log line per manifest written.
   */
  async updateProjectVersion(tree, newVersion) {
    return this.manifestsToUpdate.map(({ manifestPath }) => {
      const manifest = readManifest(tree, manifestPath)
      manifest.version = newVersion
      tree.write(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
      return `New version ${newVersion} written to manifest: ${manifestPath}`
    })
  }

  /**
   * Refuses dependency updates, which a single-package workspace never has:
   * one would mean nx.json lists more projects than this file handles.
   *
   * @param {import('nx/src/generators/tree').Tree} _tree Nx's view of the files.
   * @param {unknown} _graph The project graph.
   * @param {Record<string, string>} dependenciesToUpdate Projects and their new versions.
   * @returns {Promise<string[]>} No log lines.
   */
  async updateProjectDependencies(_tree, _graph, dependenciesToUpdate) {
    const names = Object.keys(dependenciesToUpdate)
    if (names.length > 0) throw new Error(`scripts/version-actions.mjs handles one package, but Nx asked it to update dependencies on ${names.join(', ')}.`)
    return []
  }
}
