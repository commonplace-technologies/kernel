# Releasing

All thirteen packages share one version and are released together, once a
week, on Friday, with everything merged on `main` that week:

- `@commonplace-technologies/kernel`
- `@commonplace-technologies/kernel-step`
- `@commonplace-technologies/kernel-ifc`
- `@commonplace-technologies/kernel-fold`
- `@commonplace-technologies/kernel-stl`
- `@commonplace-technologies/kernel-dxf`
- `@commonplace-technologies/kernel-3dm`
- `@commonplace-technologies/kernel-3mf`
- `@commonplace-technologies/kernel-gltf`
- `@commonplace-technologies/kernel-obj`
- `@commonplace-technologies/kernel-civil`
- `@commonplace-technologies/kernel-cityjson`
- `@commonplace-technologies/kernel-mcp`

The workflow [`.github/workflows/publish.yml`](../.github/workflows/publish.yml)
builds, checks and publishes them from a release tag. Nothing reaches npm
until a maintainer approves the run in the `npm` environment, and a version,
once published, can never be reused.

## Each Friday

1. **Notes.** `git fetch --tags && node scripts/release-changes.mjs` lists
   the pull requests merged since the last release. Write the notes from it
   in the style of earlier releases: a headline, the install line, then
   "Changes since" grouped by area, in words a user of the kernel reads.
2. **Version.** A pull request runs `npm run version:set -- <version>`,
   which sets the next version (0.x while experimental) in `package.json`,
   each package's `package.json` and `package-lock.json`, and
   updates any README sentence the release makes untrue. Merge it last, so
   the tag holds the whole week.
3. **Release.** On GitHub, Releases, Draft a new release: tag `v<version>`
   on `main`, title `v<version>`, the notes as its body. Publishing the
   release starts the Publish workflow.
4. **Approve.** In the Publish run, review the `npm` deployment and approve
   it.
5. **Check.** `npm view @commonplace-technologies/<name> version` shows the
   new version for each package (tarballs can take a few minutes more to
   download), and a clean install of each runs its README example.
6. **Quality.** Publishing the release also starts the Quality report
   workflow, which attaches `quality-<tag>.md` and `quality-<tag>.json` to
   the release: the correctness, refusal, speed, memory, interchange and
   developer measures against the release before
   ([`scripts/quality/README.md`](../scripts/quality/README.md)). Link the
   report from the notes.

If the build job fails, fix `main`, delete the release and its tag, and
start again from step 2. If only the publish job failed, for example on
authentication, fix the cause and use "Re-run failed jobs": the run uses
the workflow file at the tag. A publish job that stopped partway has already
published some packages; a new run skips any package whose version is on
npm and publishes the rest.

## Previews and patch releases

A version with a pre-release part, such as `0.2.0-pre.0`, is a preview: the
Publish workflow puts it on npm's `next` dist-tag, so `npm install` with no
tag keeps the last release and `npm install <name>@next` gets the preview.
Create its GitHub release with "Set as a pre-release" ticked.

While `main` carries changes that break hosts and the release they belong
to is not out yet, the Friday release can be cut from an earlier commit:

1. A branch from the last commit of `main` before the breaking changes,
   with a commit that sets the next patch version (for example 0.1.6).
2. Fixes that should ship in it are cherry-picked onto that branch.
3. The release `v<version>` is created on that branch, with "Set as the
   latest release" ticked, and publishes to `latest` as usual.

`main` then carries the preview version, and its previews are released from
`main`. Publish the patch release before the preview.

## Authentication

Every package publishes with npm trusted publishing: on each package's
settings page on npmjs.com, a trusted publisher for GitHub Actions names
this repository, `publish.yml` and the environment `npm`. No token is
stored.

A trusted publisher can only be added to a package that already exists. The
first version of a new package is published with a short-lived granular
token, held as the `npm` environment's `NPM_TOKEN` secret; npm tries trusted
publishing first and falls back to the token. After that first publish:
delete the secret, revoke the token, and add the package's trusted
publisher before the next release.

A new package also needs its name added to the three lists in
`publish.yml` (the already-on-npm check, the pack step and the publish
step) and to the list above.
