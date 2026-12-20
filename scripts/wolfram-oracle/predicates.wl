(* ADR-036 / ADR-118 exact-predicate reference signs: prints the grids of
   packages/kernel/src/core/math/oracle/predicates.wolfram.json. The offsets 237 and -482 put the predicate's
   zero through the middle of its grid (found by solving for the zero at i = j = 32).
   Each grid moves one point by whole ulps, u = 2^-53 (an ulp of numbers in [0.5, 1)), about a spot
   where the predicate is zero or nearly so, and records the sign of the exact determinant of the
   doubles, in rational arithmetic, row by row (i outer, j inner) as "+", "-" or "0".
   Decimal constants are the doubles JavaScript reads them as (SetPrecision of the machine number);
   the rest are exact sums with powers of two, as the test builds them. *)
x[d_] := SetPrecision[d, Infinity];
u = 2^-53; n = 64; half = 32;
q = {x[17.3], x[17.3]}; r = {x[24.1], x[24.1] - 3 2^-48};
sgn[v_] := Switch[Sign[v], 1, "+", -1, "-", 0, "0"];
grid[f_, lo_] := StringJoin[Flatten[Table[sgn[f[i, j]], {i, lo, lo + n - 1}, {j, lo, lo + n - 1}]]];
orient2d[a_, b_, c_] := (a[[1]] - c[[1]]) (b[[2]] - c[[2]]) - (a[[2]] - c[[2]]) (b[[1]] - c[[1]]);
(* The kernel's orient3d: sign[(d - a)·((b - a) × (c - a))]. *)
orient3d[a_, b_, c_, d_] := (d - a).Cross[b - a, c - a];
incircle[a_, b_, c_, d_] := Det[{Append[a - d, (a - d).(a - d)], Append[b - d, (b - d).(b - d)], Append[c - d, (c - d).(c - d)]}];
(* The kernel's insphere: the lifting determinant negated, positive inside when its orient3d(a, b, c, d) > 0. *)
insphere[a_, b_, c_, d_, e_] := -Det[Append[# - e, (# - e).(# - e)] & /@ {a, b, c, d}];
b3 = {x[17.3], x[17.3], x[17.3]}; c3 = {x[24.1], x[24.1] - 3 2^-48, x[24.1] + 5 2^-48}; d3 = {x[-3.7], x[9.1], x[2.7]};
cA = {1, 0}; cB = {0, 1}; cC = {-1, 0}; cd0 = {x[-0.28], x[-0.96]};
sA = {1, 0, 0}; sB = {0, 1, 0}; sC = {-1, 0, 0}; sD = {0, 0, 1}; se0 = {x[0.48], x[0.6], x[0.64]};
out = <|
  "source" -> "scripts/wolfram-oracle/predicates.wl", "n" -> n,
  "orient2d" -> <|"what" -> "orient2d(p, q, r), p = (0.5 + i u, 0.5 + (j + 237) u), i, j in [0, 64); q = (17.3, 17.3), r = (24.1, 24.1 - 3 * 2^-48)",
     "lo" -> 0, "signs" -> grid[orient2d[{1/2 + #1 u, 1/2 + (#2 + 237) u}, q, r] &, 0]|>,
  "orient3d" -> <|"what" -> "orient3d(a, b, c, d), a = (0.5 + i u, 0.5 + j u, 0.5 - 482 u), i, j in [0, 64); b = (17.3, 17.3, 17.3), c = (24.1, 24.1 - 3 * 2^-48, 24.1 + 5 * 2^-48), d = (-3.7, 9.1, 2.7)",
     "lo" -> 0, "signs" -> grid[orient3d[{1/2 + #1 u, 1/2 + #2 u, 1/2 - 482 u}, b3, c3, d3] &, 0]|>,
  "incircle" -> <|"what" -> "incircle((1, 0), (0, 1), (-1, 0), d), d = (-0.28 + i u, -0.96 + j u), i, j in [-32, 32)",
     "lo" -> -half, "signs" -> grid[incircle[cA, cB, cC, cd0 + {#1, #2} u] &, -half]|>,
  "insphere" -> <|"what" -> "insphere((1, 0, 0), (0, 1, 0), (-1, 0, 0), (0, 0, 1), e), e = (0.48 + i u, 0.6 + j u, 0.64), i, j in [-32, 32); the kernel's sign: positive inside when its orient3d(a, b, c, d) > 0",
     "lo" -> -half, "signs" -> grid[insphere[sA, sB, sC, sD, se0 + {#1, #2, 0} u] &, -half]|>,
  "check" -> <|"17.3 * 2^48" -> Numerator[x[17.3]], "24.1 * 2^47" -> Numerator[x[24.1]], "orient3d(b, c, d) basis" -> sgn[orient3d[{0, 0, 0}, sA, sB, sD]],
     "insphere origin" -> sgn[insphere[sA, sB, sC, sD, {0, 0, 0}]], "incircle origin" -> sgn[incircle[cA, cB, cC, {0, 0}]]|>
|>;
ExportString[out, "JSON", "Compact" -> True]
