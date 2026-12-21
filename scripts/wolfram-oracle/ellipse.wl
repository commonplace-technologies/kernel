(* ADR-107 ellipse reference values: prints the cases of packages/kernel/src/core/math/oracle/ellipse.wolfram.json.
   Every input is a dyadic rational (exactly the double the test builds), except the
   full-turn sweep, which is the double 2*Math.PI read exactly. Results to 20 digits. *)
twoPiD = 2 SetPrecision[N[Pi], Infinity];
cases = {
  <|"name" -> "axis-aligned 3:1", "center" -> {0, 0, 0}, "axisU" -> {3, 0, 0}, "axisV" -> {0, 1, 0}, "start" -> 0, "sweep" -> twoPiD|>,
  <|"name" -> "skewed conjugate pair, off origin, partial", "center" -> {1, -2, 1/2}, "axisU" -> {2, 1, 0}, "axisV" -> {1/2, 3/2, 1/4}, "start" -> 5/16, "sweep" -> 17/8|>,
  <|"name" -> "slender 10240:1", "center" -> {0, 0, 0}, "axisU" -> {10, 0, 0}, "axisV" -> {0, 2^-10, 0}, "start" -> 0, "sweep" -> twoPiD|>,
  <|"name" -> "slender 10240:1, partial across the tip", "center" -> {0, 0, 0}, "axisU" -> {10, 0, 0}, "axisV" -> {0, 2^-10, 0}, "start" -> -1/2, "sweep" -> 1|>,
  <|"name" -> "tilted 3D, reversed sweep", "center" -> {-7/2, 9/4, 7}, "axisU" -> {1, 2, 2}, "axisV" -> {-2, 1, 1/2}, "start" -> 7/4, "sweep" -> -9/2|>,
  <|"name" -> "building scale, skew", "center" -> {350, -420, 75}, "axisU" -> {60, 45/2, 0}, "axisV" -> {-15, 40, 30}, "start" -> 0, "sweep" -> twoPiD|>,
  <|"name" -> "near-round, skewed by 2^-30", "center" -> {0, 0, 0}, "axisU" -> {1, 0, 0}, "axisV" -> {2^-30, 1, 0}, "start" -> 0, "sweep" -> twoPiD|>
};
n20[x_] := N[x, 20];
(* The real roots of a polynomial in z = tan(θ/2); θ = π (z = ∞) is checked by each caller. *)
realRoots[num_] := If[FreeQ[num, z], {}, Cases[NSolve[num == 0 && Element[z, Reals], z, WorkingPrecision -> 60], {z -> r_} :> r]];
v20[v_] := N[#, 20] & /@ v;
caseOut[c_] := Module[{C0 = c["center"], U = c["axisU"], V = c["axisV"], s = c["start"], w = c["sweep"],
    P, dP, lo, hi, full, N0, a, b, uL, major, foci, tOf, inSpan, len, bbox, area, cen,
    queries, nearest, planes, crossings, tanFrom, tangents, sv, svd},
  P[th_] := C0 + Cos[th] U + Sin[th] V;
  dP[th_] := -Sin[th] U + Cos[th] V;
  lo = Min[s, s + w]; hi = Max[s, s + w]; full = Abs[w] >= twoPiD;
  N0 = Normalize[Cross[U, V]];
  inSpan[th_] := full || Mod[Sign[w] (th - s), 2 Pi] <= Abs[w];
  tOf[th_] := Mod[Sign[w] (th - s), 2 Pi]/Abs[w];
  (* Length: the arc-length integral at 40 digits, panels at quarter turns. *)
  len[t0_, t1_] := With[{a0 = Min[s + t0 w, s + t1 w], a1 = Max[s + t0 w, s + t1 w]},
    NIntegrate[Norm[dP[th]], Evaluate[Join[{th, a0}, Select[Range[-8, 8] Pi/2, a0 < # < a1 &], {a1}]],
     WorkingPrecision -> 40, PrecisionGoal -> 25, MaxRecursion -> 30]];
  (* Principal axes: the singular values of [U V]. *)
  svd = SingularValueDecomposition[N[Transpose[{U, V}], 50]];
  a = svd[[2, 1, 1]]; b = svd[[2, 2, 2]];
  major = a svd[[1, All, 1]];
  foci = If[a - b > 0, {C0 + Sqrt[a^2 - b^2] major/a, C0 - Sqrt[a^2 - b^2] major/a}, Null];
  (* Box: each coordinate's extremes over the span by root-finding its derivative. *)
  bbox = Module[{cands, pts},
    cands = Join[{s, s + w}, Flatten[Table[If[U[[i]] == 0 && V[[i]] == 0, Nothing, ArcTan[U[[i]], V[[i]]] + k Pi], {i, 3}, {k, -4, 4}]]];
    cands = Select[cands, (full || inSpan[#]) &];
    pts = N[P /@ cands, 50];
    {Min /@ Transpose[pts], Max /@ Transpose[pts]}];
  area = Abs[w]/2 Norm[Cross[U, V]];
  cen = C0 + Integrate[rho^2 (Cos[th] U + Sin[th] V), {rho, 0, 1}, {th, lo, hi}]/Integrate[rho, {rho, 0, 1}, {th, lo, hi}];
  (* Nearest point: every stationary point of |P(θ) - q|² (the tan-half-angle quartic), θ = π, the two ends. *)
  queries = With[{L = Max[Norm[U], Norm[V]]}, {
     C0 + U/2 + V/4,
     C0 + (3/2) U - V,
     C0 + V/8,
     C0 + (2/3) U + (1/3) V + L N0/4,
     C0 - (5/4) U + (5/4) V}];
  nearest[q_] := Module[{f, num, roots, ths, best},
    f[th_] := (P[th] - q).dP[th];
    num = Numerator[Together[f[th] /. {Cos[th] -> (1 - z^2)/(1 + z^2), Sin[th] -> 2 z/(1 + z^2)}]];
    roots = realRoots[num];
    ths = Join[2 ArcTan[roots], {Pi, s, s + w}];
    ths = Select[ths, inSpan];
    best = First[SortBy[ths, N[Norm[P[#] - q]^2, 60] &]];
    <|"query" -> v20[q], "point" -> v20[P[best]], "distance" -> n20[Norm[P[best] - q]], "t" -> n20[If[full, tOf[best], Clip[tOf[best], {0, 1}]]]|>];
  (* Plane crossings n·P(θ) = d, in the span. *)
  planes = {{{0, 1, 0}, C0[[2]] + V[[2]]/3}, {Normalize[U + N0], N0.C0 + Normalize[U + N0].C0 + 1/10}, {N0, N0.C0 + 1/1000}};
  crossings[{nn_, d_}] := Module[{num, roots, ths},
    num = Numerator[Together[(nn.P[th] - d) /. {Cos[th] -> (1 - z^2)/(1 + z^2), Sin[th] -> 2 z/(1 + z^2)}]];
    roots = realRoots[num];
    ths = Select[Join[2 ArcTan[roots], If[Abs[N[nn.P[Pi] - d, 60]] < 10^-40, {Pi}, {}]], inSpan];
    <|"normal" -> v20[nn], "d" -> n20[d], "t" -> Sort[n20 /@ (tOf /@ ths)]|>];
  (* Tangent points from a point in the plane outside the curve. *)
  tanFrom = C0 + 2 U + V/2;
  tangents = Module[{num, roots, ths},
    num = Numerator[Together[((P[th] - tanFrom).Cross[N0, dP[th]]) /. {Cos[th] -> (1 - z^2)/(1 + z^2), Sin[th] -> 2 z/(1 + z^2)}]];
    roots = realRoots[num];
    ths = Select[Join[2 ArcTan[roots], If[Abs[N[(P[Pi] - tanFrom).Cross[N0, dP[Pi]], 60]] < 10^-40, {Pi}, {}]], inSpan];
    <|"from" -> v20[tanFrom], "t" -> Sort[n20 /@ (tOf /@ ths)]|>];
  <|"name" -> c["name"], "center" -> N[C0], "axisU" -> N[U], "axisV" -> N[V], "startAngle" -> N[s], "sweepAngle" -> N[w],
    "length" -> n20[len[0, 1]],
    "lengths" -> {<|"t0" -> 1/8., "t1" -> 5/8., "length" -> n20[len[1/8, 5/8]]|>, <|"t0" -> 0.9375, "t1" -> 0.25, "length" -> n20[len[1/4, 15/16]]|>},
    "a" -> n20[a], "b" -> n20[b], "major" -> v20[major],
    "foci" -> If[foci === Null, Null, v20 /@ foci],
    "bboxMin" -> v20[bbox[[1]]], "bboxMax" -> v20[bbox[[2]]],
    "sectorArea" -> n20[area], "sectorCentroid" -> v20[cen],
    "nearest" -> (nearest /@ queries), "planeCrossings" -> (crossings /@ planes), "tangentPoints" -> tangents|>];
(* `which` picks the cases to print (all of them by default); the output is pasted into the fixture. *)
If[! ValueQ[which], which = All];
ExportString[caseOut /@ cases[[which]] /. x_Real /; x == 0 :> 0, "JSON", "Compact" -> True]
