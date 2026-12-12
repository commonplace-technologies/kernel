# Plain-word cases: the record

`record.json` holds the outcome of every case under `scripts/bench/cases/`
the last time it was written (`BENCH_WRITE=1 npm run bench`): `pass`,
`refused`, `wrong` or `crashed`. `npm run bench` runs the cases again and
fails when a case that passed no longer does.

The cases are brep-bench's (github.com/bmander/brep-bench, `cases/`,
MIT OR Apache-2.0), fetched at the commit `scripts/step-measure.mjs` pins:
each describes a solid in words and gives its volume and area in closed
form. Each file under `scripts/bench/cases/<category>/<name>.ts` builds one
of them with the kernel, as a caller would; the solid is written as STEP and
measured by brep-bench's independent reader. A case the kernel cannot build
throws `Refused` with the reason. Nothing here compares kernels: the
answers come from the cases.

To add a case: write its file, run `BENCH_ONLY=<category>/<name> npm run bench`,
then `BENCH_WRITE=1 npm run bench` and commit the record with it. When a
kernel change turns a `refused` or `wrong` case into a pass, the run prints
it under `improved`; write the record in the same pull request.
