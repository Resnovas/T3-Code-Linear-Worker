/**
 * @file tests/support/fixtures.ts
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

// Synthetic fixtures. They copy the shapes T3 Code sends, never real data:
// every provider, model, project and folder name here is made up.

/** An `orchestrator_capabilities` answer with the cases the model list handles. */
export const capabilities = {
  parentThreadId: null,
  inheritedProviderInstanceId: null,
  inheritedModel: null,
  inheritedOptions: [],
  runtimeMode: 'full-access',
  interactionMode: 'default',
  features: { threadManagement: true },
  providers: [
    {
      providerInstanceId: 'alpha',
      driverKind: 'alpha',
      displayName: 'Alpha',
      canRunChildTask: true,
      canRunCrossProviderChildTask: true,
      constraints: [],
      models: [
        {
          id: 'alpha-large',
          options: [
            { id: 'reasoningEffort', values: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], default: 'low' },
            { id: 'serviceTier', values: ['default', 'priority'], default: 'default' },
          ],
          favorite: true,
        },
        { id: 'alpha-small', options: [{ id: 'reasoningEffort', values: ['low', 'medium'], default: 'low' }] },
      ],
    },
    {
      providerInstanceId: 'beta',
      driverKind: 'beta',
      displayName: 'Beta',
      canRunChildTask: true,
      canRunCrossProviderChildTask: true,
      constraints: [],
      models: [
        {
          id: 'beta-one',
          label: 'Beta One',
          options: [
            { id: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max', 'deepthink'], default: 'medium' },
            { id: 'turboMode', values: [false, true] },
            { id: 'ultracode', values: [true, false] },
          ],
          favorite: true,
        },
        { id: 'beta-two', label: 'Beta Two', options: [{ id: 'effort', values: ['low', 'high'], default: 'high' }] },
      ],
    },
    {
      providerInstanceId: 'gamma',
      driverKind: 'gamma',
      displayName: 'Gamma',
      canRunChildTask: true,
      canRunCrossProviderChildTask: false,
      constraints: [],
      models: [{ id: 'gamma-default', label: 'Gamma Default', options: [{ id: 'thought_level', values: ['low', 'medium', 'high', 'xhigh'], default: 'high' }] }],
    },
    {
      providerInstanceId: 'delta',
      driverKind: 'delta',
      displayName: 'Delta',
      canRunChildTask: false,
      canRunCrossProviderChildTask: false,
      constraints: ['Provider instance is disabled.'],
      models: [{ id: 'delta-default', favorite: true }],
    },
  ],
}

/**
 * Two pages of `t3_project_list`, to exercise the cursor. The fake T3 serves
 * each folder under its own temporary folder instead of `/synthetic/`.
 */
export const projectPages = [
  {
    projects: [
      { id: 'project-one', title: 'Project One', workspaceRoot: '/synthetic/src/project-one' },
      { id: 'project-two', title: 'Project Two', workspaceRoot: '/synthetic/elsewhere/project-two' },
    ],
    nextCursor: 'page-2',
  },
  { projects: [{ id: 'project-three', workspaceRoot: '/synthetic/src/project-three' }], nextCursor: null },
]
