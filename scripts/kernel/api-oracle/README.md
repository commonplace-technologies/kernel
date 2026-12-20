# API oracle

Scores the kernel's published API against two layers of rules, so drift can
be measured release by release:

- **Consensus**: what published API guidelines agree on, each rule cited to
  its sources: the Rust API Guidelines, the Framework Design Guidelines,
  Google's API Improvement Proposals and TypeScript Style Guide, the
  TypeScript handbook, Joshua Bloch's *How to Design a Good API and Why it
  Matters*, Semantic Versioning, and Isaac Z. Schlueter's *Designing APIs for
  Asynchrony*.
- **House**: the kernel's own grammar (subject, verb, arguments, adjuncts,
  reply), a draft that goes beyond the consensus.

Where the sources disagree, `CONFLICTS` in `rules.mjs` names them and records
which side the oracle takes. `EXEMPTIONS` lists the names the kernel does not
choose (the `./math` port of three.js, a field fixed by the Model Context
Protocol), with the rules they are left out of and why. `RULESET` changes whenever a rule or a choice
does; `history.mjs` then scores every release again, so the line stays
comparable.

The oracle reports; the ratchet enforces. `ratchet.mjs` compares every
rule's violations with `baseline.json`, the list the kernel still has, and
fails `npm run check:api` on a new violation. The list only shrinks: when a
fix lands, `node scripts/kernel/api-oracle/ratchet.mjs --write` takes it off
in the same pull request.

```
npm run api:oracle                                   # score this checkout
node scripts/kernel/api-oracle/oracle.mjs --root <dir>   # score another checkout
API_ORACLE_CALLS=/tmp/calls.json npx vitest run tests/core/apiOracleCalls.test.ts
node scripts/kernel/api-oracle/history.mjs --calls /tmp/calls.json   # rescore every release into history.json
```

| File | What it does |
|---|---|
| `collect.mjs` | Reads the published surface of a checkout: exported names, every function a host can call, every field of every type it can reach |
| `rules.mjs` | The rules, their sources, the conflicts register, and the scoring |
| `oracle.mjs` | Scores one checkout and prints a summary, or writes the full result as JSON |
| `ratchet.mjs` | Fails on a violation not in `baseline.json`, or on a listed one that is fixed; `--write` records today's list |
| `history.mjs` | Scores every release tag and this checkout into `history.json` |
| `tests/core/apiOracleCalls.test.ts` | The call checks: every verb, given operands its schema rejects, refuses with `invalid-operands` through the verb and `canRun` |

A layer's score is the mean of its rules' scores; a rule's score is the share
of the items it examined that pass. The call checks need the checkout's verbs
to run, so past releases have none; they are reported on their own and left
out of the layer scores.
