# macOS check

A hand check of this program on a Mac, run once before the first release and again after big
changes. CI already runs the tests and installs the package on macOS; this checklist covers what
needs the real apps: T3 Code, Linear's worker and a signed-in Linear account.

Note the Mac model and chip, the macOS version, `node --version`, T3 Code's version and the
worker's build. Then work through the steps and note anything that differs from the expected result.

## Install

Before the first release, install from a checkout:

```shell
pnpm install --frozen-lockfile
node scripts/check-package.mjs
node scripts/prepare-release.mjs
cd release && npm pack && npm install --global ./resnovas-t3-code-linear-worker-*.tgz
```

`check-package.mjs` should end with "installs and starts on darwin". After the first release, use
`npm install --global @resnovas/t3-code-linear-worker` instead.

1. `t3-linear-worker --version` prints the version.
2. With T3 Code open, `t3-linear-worker doctor` passes every check. The target paths it prints are
   under `/Users/...` or `/opt/homebrew/...` and exist.
3. `t3-linear-worker setup --dry-run` lists your T3 projects that are Git checkouts. Run
   `t3-linear-worker setup` and answer yes. Run `doctor` again: no folder is reported missing.
4. Run `setup` once more: it has nothing to do. A folder already listed with different letter case
   is not added again, because macOS folder names ignore case.

## Sessions

5. In Linear, start an agent session on an issue and pick the `t3` agent. The model picker shows
   your favourite T3 models. Send a short task: the thread appears in T3 under your project, and
   T3's reply and tool steps show in Linear.
6. Send a follow-up with an image attached. T3 receives the image.
7. Ask for something that makes T3 ask you a question. The question appears in Linear as a form,
   and your answer reaches T3.
8. Send a long task and press Stop in Linear. The T3 run stops.
9. Type a message in the T3 thread. It shows in the Linear session as quoted agent text, with
   T3's reply.
10. Quit and reopen T3 Code, then send another message from Linear. The session carries on.
11. Leave a session idle, put the Mac to sleep for a few minutes and wake it. Send a message: the
    session carries on, or Linear starts it again cleanly.

## Clean up

12. `t3-linear-worker setup --remove` takes the `t3` agent out of the worker's settings.
13. `npm uninstall --global @resnovas/t3-code-linear-worker`.

Report the results in an issue, and update the requirements in the README once the check passes.
