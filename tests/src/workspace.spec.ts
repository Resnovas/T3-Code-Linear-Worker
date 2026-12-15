/**
 * @file tests/src/workspace.spec.ts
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

import { NodeContext } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { join } from 'node:path'
import { projectTitle, realPath, resolveWorkspace, samePath, workspaceStrategy } from '../../src/workspace.js'
import { makeRepository } from '../support/git.js'

describe('samePath', () => {
  it('ignores case on Windows and macOS, and trailing separators everywhere', () => {
    expect(samePath('C:\\Src\\Demo\\', 'c:/src/demo', 'win32')).toBe(true)
    expect(samePath('C:\\', 'c:\\', 'win32')).toBe(true)
    expect(samePath('C:\\', 'C:\\src', 'win32')).toBe(false)
    expect(samePath('/Src/Demo/', '/src/demo', 'darwin')).toBe(true)
    expect(samePath('/src/Demo', '/src/demo', 'linux')).toBe(false)
    expect(samePath('/src/demo//', '/src/./demo', 'linux')).toBe(true)
    expect(samePath('/', '/', 'linux')).toBe(true)
  })
})

describe('workspaceStrategy and projectTitle', () => {
  it('works in the project folder from the main checkout and in the worktree otherwise', () => {
    expect(workspaceStrategy({ cwd: '/h/demo/app', worktreeRoot: '/h/demo/', projectRoot: '/h/demo' }, 'linux')).toStrictEqual({ type: 'root' })
    expect(workspaceStrategy({ cwd: '/h/demo-wt', worktreeRoot: '/h/demo-wt', projectRoot: '/h/demo' }, 'linux'))
      .toStrictEqual({ type: 'existing_worktree', worktreePath: '/h/demo-wt' })
  })

  it('titles a project after its folder', () => {
    expect(projectTitle('/h/src/demo')).toBe('Linear: demo')
    expect(projectTitle('/h/src/demo/')).toBe('Linear: demo')
    expect(projectTitle('/')).toBe('Linear: /')
  })
})

describe('resolveWorkspace', () => {
  it.scoped('finds the main checkout from itself, a sub-folder and a linked worktree', () =>
    Effect.gen(function* () {
      const repository = yield* makeRepository()
      const main = repository.real(repository.main)
      const worktree = repository.real(repository.worktree)
      expect(yield* resolveWorkspace(repository.main)).toStrictEqual({ cwd: main, worktreeRoot: main, projectRoot: main })
      expect(yield* resolveWorkspace(repository.mainSub)).toStrictEqual({ cwd: repository.real(repository.mainSub), worktreeRoot: main, projectRoot: main })
      expect(yield* resolveWorkspace(repository.worktreeSub)).toStrictEqual({ cwd: repository.real(repository.worktreeSub), worktreeRoot: worktree, projectRoot: main })
      const plain = repository.real(repository.plain)
      expect(yield* resolveWorkspace(repository.plain)).toStrictEqual({ cwd: plain, worktreeRoot: plain, projectRoot: plain })
    }).pipe(Effect.provide(NodeContext.layer)))

  it.effect('fails with one sentence for a folder that does not exist', () =>
    Effect.gen(function* () {
      const missing = join('/', 'synthetic-missing-folder', 'demo')
      expect((yield* Effect.flip(realPath(missing))).message).toBe('The folder ' + missing + ' could not be found.')
      expect((yield* Effect.flip(resolveWorkspace(missing))).message).toBe('The folder ' + missing + ' could not be found.')
    }).pipe(Effect.provide(NodeContext.layer)))
})
