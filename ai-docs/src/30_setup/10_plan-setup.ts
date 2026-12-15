/**
 * @file ai-docs/src/30_setup/10_plan-setup.ts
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

/**
 * @title Plan and apply a setup change
 *
 * Parse the file first and refuse to touch it when `parseSettings` returns a
 * left. The plan is pure, so the same settings and project folders always give
 * the same change; `isSetUp` says when there is nothing to write.
 */
import { Either } from 'effect'
import { applySetup, describeSetup, isSetUp, parseSettings, planSetup, renderSettings, targetEntry } from '../../../src/setup-plan.js'

// A synthetic settings file with a key setup must keep in place.
const parsed = parseSettings('{"channel":"prod","vcs":{"knownCheckouts":["~/src"]}}')
const settings = Either.isRight(parsed) ? parsed.right : undefined

const plan = planSetup(settings, {
  name: 't3',
  entry: targetEntry('/usr/bin/node', '/opt/worker/dist/bin.js'),
  // The first folder is covered by `~/src`, so only the second is added.
  projectFolders: ['/home/example/src/app', '/home/example/other/tool'],
  home: '/home/example',
  platform: 'linux',
})

// The lines shown before the question, and the file's new text.
export const shown = isSetUp(plan) ? [] : describeSetup(plan, '/home/example/.linear/local-coding-worker/config.json', true)
export const text = renderSettings(applySetup(settings, plan))
