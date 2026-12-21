# Hunt guards

One generated guard test per fuzz hunt bucket, `hunt-<bucket>.test.ts`, committed by the PR that fixes the bucket with `it.fails` flipped to `it`. The hunt writes each guard into its bucket's issue (see `../README.md`).
