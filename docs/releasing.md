# Releasing

This guide is for maintainers. Releases go through the house release workflow
(`House release`, `.github/workflows/house-release.yml`), which is described in full in
[the house workflow docs](https://github.com/Resnovas/.github/blob/main/docs/workflows.md#release).
Never run `nx release` or `npm publish` by hand, except for the one first publish below.

## What a release does

1. Nx reads the conventional commits since the last `v*` tag and picks the next version: `feat` is
   a minor version, `fix`, `perf` and `revert` a patch, a breaking change a major version.
2. The version is written to `package.json` in a release commit that is tagged `v<version>` and
   never merged, so `package.json` on `main` keeps `0.0.0`. The program reads its version from the
   installed `package.json`, so the published program reports the released version.
3. The release notes go to a GitHub release and, through a pull request named
   `chore(release): changelogs for v<version>`, to `CHANGELOG.md`. Merge that pull request before
   the next release.
4. From the tag, the Nx target `release-package` (`scripts/prepare-release.mjs`) builds the program
   into an emptied `dist/` and writes `release/`: `dist/` without source maps, `README.md`, `LICENSE`
   and a `package.json` without the development scripts. The workflow publishes `release/` to npm
   with provenance, through trusted publishing.

`release.config.json` holds these settings. It sets no `firstRelease`, so merging to `main` does
not release anything until the first release below has been made by hand.

Every pull request gets a release preview comment. Until the first release, it says the next
release is v1.0.0, the house default for a first release; ignore that number, because the first
release is made by hand as 0.1.0. After that, the comment shows the version and notes a merge would
release. CI's `package` job checks each change the way a release would: it prepares `release/`,
packs it, installs it on Linux, macOS and Windows, and runs the installed command.

## The first release

Trusted publishing can only be set on a package that already exists on npm, so the first version
is published by hand once.

1. Check the house app is set up: the organisation variable `RESNOVAS_BOT_APP_ID` and secret
   `RESNOVAS_BOT_PRIVATE_KEY`, with the app installed on this repository. If a tag ruleset
   protects `v*` tags, the workflow token must be allowed to create them.
2. In GitHub, open Actions, choose House release and select Run workflow on `main`, with `dry-run`
   ticked, `specifier` set to `0.1.0` and `first-release` ticked. Read the version and notes it
   prints.
3. Run it again with `dry-run` cleared. It tags `v0.1.0` and drafts the GitHub release. Its
   `artifacts` job then stops with "is not on npm yet". That is expected.
4. On your own machine, signed in to npm with publish rights for the `@resnovas` scope:

   ```shell
   git fetch --tags
   git switch --detach v0.1.0
   pnpm install --frozen-lockfile
   node scripts/prepare-release.mjs
   cd release
   npm publish --access public --provenance=false
   ```

   Provenance can only be made in CI, so this one publish goes without it; the workflow's later
   publishes have it.

5. Back in GitHub, re-run the failed jobs of the release run. The publish step finds `0.1.0` already
   on npm and skips it, and the GitHub release is published.
6. Merge the changelog pull request.

## Trusted publishing

npm expires a new trusted publisher unless the workflow publishes with it within 2 days. The re-run
in step 5 above skips the publish, so it does not count. Add the trusted publisher when the next
release is about to be merged, that is a pull request with a `feat` or `fix` commit:

1. On npmjs.com, open the package's settings and add a trusted publisher: GitHub Actions,
   organisation `Resnovas`, repository `T3-Code-Linear-Worker`, workflow `house-release.yml`, no
   environment. Under allowed actions, tick `npm publish` as well as staged publishing, because the
   house workflow runs `npm publish`.
2. Merge the pull request within 2 days. The release publishes to npm without a token.

If the trusted publisher expires before a release uses it, add it again. Once it has published,
every merge to `main` whose commits call for a version is released.

## Known advisory: toml

`@effect/cli` asks for `toml` `^4.3.0`, which has high-severity advisories. `pnpm-workspace.yaml`
overrides it to 5.0.1, but pnpm overrides apply to this checkout only, so `npm audit` in an install
of the published package reports `toml` 4.x. `@effect/cli` only parses TOML for file options and
config files, and this program uses none of them, so the parser never gets any input. A test
(`tests/src/toml-advisory.spec.ts`) fails if the program starts using them. Drop the override and
this section once `@effect/cli` depends on a fixed `toml`.
