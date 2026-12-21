# Contributing

Thank you for helping. Bug reports, failing models, fixes, tests and
corrections to the guides are all welcome.

## Before you start

- **Bugs.** Open an issue with the smallest input that shows the problem:
  the calls and their arguments, or a file the kernel reads. Say what you
  expected and what happened. A refusal with a clear reason is the
  kernel's intended answer to input it cannot handle, so say why you
  expected it to succeed.
- **Test models.** A model from a real project, or a paper-surface design
  the kernel should be able to make, is one of the most useful things you
  can send. Use the "Share a test model" issue form; it asks for the
  model, what the kernel should do with it, and permission to keep it as a
  test.
- **Security problems.** Do not open a public issue. Follow
  [`SECURITY.md`](SECURITY.md).
- **Changes to the public API** (anything `packages/kernel/src/kernel/` exports): open an
  issue first. The API is versioned with the package, and a change to it
  needs agreement before code.
- **Larger changes** (a new verb, a new kind of geometry, a change to how
  an operation decides what to do): open an issue first, so the approach
  can be agreed before you spend time on it.

- **Feature requests.** Use the "Feature request" issue form. Write it so
  that a reader who has only the kernel and its documentation can follow
  it: the model or workflow you are working on, where the kernel falls
  short, and the public API you would like to call. Leave out links to
  private repositories, private issues and internal names, and describe
  code elsewhere in your own words unless it is public. Write in American
  English, as the kernel's documentation does.

Small fixes, tests and documentation corrections can go straight to a
pull request.

## Build and test

You need Node.js 20 or later.

```sh
npm ci
npm run check:kernel-package   # the package boundary and both type checks
npm run check:ratchets         # file sizes, export tags, package health, link writes
npm run build:kernel           # dist-kernel/ and dist-kernel-step/
npm run test:kernel-package    # the built packages, used as a consumer uses them
npm run test:clean-install     # the packed tarballs, installed by npm into an empty project
npm test                       # the kernel's tests
```

The full suite takes a few minutes. While you work, run the tests beside
the files you change, for example
`npx vitest run packages/kernel/src/core/half-edge/HalfEdgeMesh.test.ts`.

## What a pull request needs

- **A test.** A fix comes with a test that fails without it. A new
  behavior comes with tests of its normal case, its edge cases and its
  refusals.
- **Green checks.** CI runs the package checks, the build and the full
  suite on every pull request. A first-time contributor's run starts once a
  maintainer approves it.
- **No ground lost.** `npm run check:ratchets` holds four numbers that
  only go down: no source file passes 1,000 lines (the few that already do
  may shrink, not grow), every export in the kernel's `src/core` and the
  packages beside it carries `@public`,
  `@experimental` or `@internal`, the package health numbers stay at
  zero, and no code outside `packages/kernel/src/core/half-edge/` writes the mesh's links
  by hand. When a number falls, the script names the `--write` that
  lowers its baseline; commit that with the change.
- **No new tolerances by hand.** Distances and angles that decide
  whether two things coincide come from the tolerance basis
  (`packages/kernel/src/core/math/tolerances/`), never from a new literal such as `1e-9`.
- **Known limitations stay honest.** If your change fixes a known
  limitation, retire its entry; if it finds a new one, add an entry and
  its regression test. [`docs/limitations/README.md`](docs/limitations/README.md)
  says how.
- **American English** in code, comments, messages and guides.
- **One change per pull request**, with a description of what changes for
  someone calling the kernel.

Pull requests are merged by squash, so the pull request's title becomes
the commit message: write it as a plain sentence about the change.

## Sign your work (Developer Certificate of Origin)

Every commit in a pull request must carry a `Signed-off-by` line with
your real name and an email address you can be reached at:

```
Signed-off-by: Jane Doe <jane@example.com>
```

`git commit -s` adds it. By signing off you certify the
[Developer Certificate of Origin 1.1](https://developercertificate.org/):
that you wrote the change, or otherwise have the right to submit it under
this project's license. A check on each pull request looks for the line;
if you forgot it, `git commit --amend -s` (or
`git rebase --signoff main` for several commits) and push again.

## License

The kernel is licensed under the [Apache License, Version 2.0](LICENSE).
As section 5 of that license says, a contribution you submit is licensed
under the same terms, with no additional conditions.
