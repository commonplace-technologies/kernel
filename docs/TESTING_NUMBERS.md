# How the kernel is tested: the numbers

Most of this kernel was written with an AI model. That is a reason to test
it harder than usual, and to show the results. This page gives the numbers
as they stand, the weak ones included. Each is measured by a script in this
repository that anyone can run, and each is held by a check that lets it
improve and stops it from slipping.

As of 1 January 2027:

| What | Number | How often |
| --- | --- | --- |
| Tests | About 20,200, in 2,248 files | Every pull request |
| Statements a test runs | 90% | Measured nightly |
| Functions a test calls | 93% | Measured nightly |
| Branches a test takes | 83% | Measured nightly |
| Error paths a test reaches (`throw` statements) | 32% | Measured nightly |
| Fuzzing | 44 machine-hours a night (24 machines, 110 minutes each) | Nightly |
| Fuzz finds kept as tests | 442 | Every pull request |
| Models from public collections, each checked against a recorded result | 3,292, in 13 suites | Nightly |

## Would a test notice a fault?

Coverage says a test ran a line. It does not say the test would fail if the
line were wrong. So each week a script plants 40 small faults, one at a
time, in each of the files everything else leans on (a `<` turned into
`<=`, a check removed, a constant changed) and runs that file's tests. This
is mutation testing. Which faults are planted is decided by a seed, and the
seed is the number GitHub gives that week's run: nobody picks it, it is new
each week, and no test was written with those faults in view. The report
prints the seed, so anyone can plant the same faults again. The share of
planted faults that some test noticed, on the main branch:

| File | What it does | Planted faults noticed |
| --- | --- | --- |
| `ExactPredicates.ts` | Decides which side of a line or plane a point is on, exactly | 75% |
| `dxfRead.ts` | Reads DXF files | 70% |
| `StoredGeometryCheck.ts` | Checks a saved model as it loads | 65% |
| `kernelOperands.ts` | Checks what a caller passes in | 58% |
| `ArcMath.ts` | Arc geometry | 55% |
| `MeshValidator.ts` | Checks that a model is valid | 50% |
| `stlRead.ts` | Reads STL files | 48% |
| `FacesMeet.ts` | Finds faces that pass through each other | 43% |

Measured on 1 January 2027 at commit 8737ba1, with seed 1661426798.

A planted fault that no test notices is not always a missing test, but it
usually is. For the validator we planted a separate sample of 100 faults
and sorted every one that went unnoticed, by rules written down before the
run: 65 were noticed, and of the other 35 only 2 could change nothing a
caller can see. The remaining 33 are tests we owe, and we are writing them.

A second sample, with a fixed seed, is planted each week as well. It is the
same faults every week, so a fall in its share means a test was lost, and a
check holds it. Its share is not quoted here, because we have written tests
with its survivors in view.

## What these numbers do not show

The planted-fault share is a sample of 40 faults a file and can move by ten
points from one sample to the next. Two thirds of the error paths are not
yet reached by any test, which is the weakest number on this page and the
one we are working on. No number here says the kernel has no faults. If you
find one, the kernel's [security policy](../SECURITY.md) and
[issue tracker](https://github.com/commonplace-technologies/kernel/issues)
say how to tell us, and a fault that a stranger finds becomes a test.

## Run it yourself

`npm test` runs the tests. `npm run coverage:report` and `npm run mutation`
are the two scripts behind the tables above; each says at its top how to
run it.
