(* ADR-107 conic × conic reference crossings: prints the pairs of packages/kernel/src/core/math/oracle/conics.wolfram.json.
   A conic is {C, U, V, start, sweep}: P(θ) = C + cos θ U + sin θ V. An arc is given as
   its center, unit normal, unit reference axis and radius, and read as U = r·ref,
   V = r·(normal × ref). Inputs are dyadic rationals or doubles read exactly; the full
   turn is the double 2*Math.PI. Each crossing is a real root of the quartic in
   z = tan(θ_A/2) that puts A's point on B's implicit form x² + y² = 1 (coplanar pairs),
   or a point where B pierces A's plane and lies on A (the one pair that is not). *)
twoPiD = 2 SetPrecision[N[Pi], Infinity];
dbl[x_] := SetPrecision[N[x], Infinity];
ell[c_, u_, v_, s_: 0, w_: twoPiD] := <|"kind" -> "ellipse", "center" -> c, "axisU" -> u, "axisV" -> v, "start" -> s, "sweep" -> w|>;
arc[c_, n_, ref_, r_, s_: 0, w_: twoPiD] := <|"kind" -> "arc", "center" -> c, "normal" -> n, "refAxis" -> ref, "radius" -> r, "start" -> s, "sweep" -> w,
   "axisU" -> r ref, "axisV" -> r Cross[n, ref]|>;
e1 = {1, 2, 2}; e2 = {-2, 1, 1/2}; o = {350, -420, 75};
pairs = {
  <|"name" -> "generic: four crossings, asymmetric",
    "a" -> ell[{1/4, -1/8, 0}, {3, 1/2, 0}, {-3/4, 3/2, 0}], "b" -> ell[{1/2, 3/8, 0}, {1/2, 9/4, 0}, {-7/4, 1/4, 0}]|>,
  <|"name" -> "ellipse arc x circular arc, both partial",
    "a" -> ell[{1/4, -1/8, 0}, {3, 1/2, 0}, {-3/4, 3/2, 0}, 1/2, 15/4], "b" -> arc[{1, 1/2, 0}, {0, 0, 1}, {1, 0, 0}, 7/4, -1, 4]|>,
  <|"name" -> "grazing at both major vertices (circle 2^-12 inside the vertex)",
    "a" -> ell[{0, 0, 0}, {4, 0, 0}, {0, 1, 0}], "b" -> arc[{0, 0, 0}, {0, 0, 1}, {1, 0, 0}, 4 - 2^-12]|>,
  <|"name" -> "near-tangent pair, circle lifted 2^-20",
    "a" -> ell[{0, 0, 0}, {2, 0, 0}, {0, 1, 0}], "b" -> arc[{0, 2^-20, 0}, {0, 0, 1}, {1, 0, 0}, 1]|>,
  <|"name" -> "near-tangent pair, circle lifted 2^-40",
    "a" -> ell[{0, 0, 0}, {2, 0, 0}, {0, 1, 0}], "b" -> arc[{0, 2^-40, 0}, {0, 0, 1}, {1, 0, 0}, 1]|>,
  <|"name" -> "tilted plane, building scale, skew conjugate pairs",
    "a" -> ell[o, 32 (2 e1 + e2/4), 32 (-e1/2 + 3 e2/2)], "b" -> ell[o + 16 e1 - 8 e2, 32 (e1/4 + 2 e2), 32 (-7/4 e1 + e2/8)]|>,
  <|"name" -> "not coplanar: a vertical circle through two points of a flat ellipse",
    "a" -> ell[{0, 0, 0}, {2, 0, 0}, {0, 1, 0}], "b" -> arc[{1, 0, 0}, {1, 0, 0}, {0, 1, 0}, dbl[Sqrt[3]/2]]|>
};
n20[x_] := N[x, 20];
v20[v_] := N[#, 20] & /@ v;
realRoots[num_] := If[FreeQ[num, z], {}, Cases[NSolve[num == 0 && Element[z, Reals], z, WorkingPrecision -> 80], {z -> r_} :> r]];
toZ = {Cos[th] -> (1 - z^2)/(1 + z^2), Sin[th] -> 2 z/(1 + z^2)};
full[k_] := Abs[k["sweep"]] >= twoPiD;
inSpan[k_, t_] := full[k] || Mod[Sign[k["sweep"]] (t - k["start"]), 2 Pi] <= Abs[k["sweep"]];
tOf[k_, t_] := Mod[Sign[k["sweep"]] (t - k["start"]), 2 Pi]/Abs[k["sweep"]];
P[k_, t_] := k["center"] + Cos[t] k["axisU"] + Sin[t] k["axisV"];
dP[k_, t_] := -Sin[t] k["axisU"] + Cos[t] k["axisV"];
nrm[k_] := Normalize[Cross[k["axisU"], k["axisV"]]];
(* Coordinates of p in k's frame: p = C + x U + y V + h N. *)
coords[k_, p_] := LinearSolve[Transpose[{k["axisU"], k["axisV"], nrm[k]}], p - k["center"]];
pairOut[pr_] := Module[{A = pr["a"], B = pr["b"], coplanar, ths, out},
  coplanar = Abs[N[nrm[A].nrm[B], 60]] == 1 && Abs[N[coords[B, A["center"]][[3]], 60]] < 10^-50;
  ths = If[coplanar,
    Module[{xy, num},
      xy = coords[B, P[A, th]][[;; 2]];
      num = Numerator[Together[(xy.xy - 1) /. toZ]];
      Join[2 ArcTan[realRoots[num]], If[Abs[N[(# . # &)[coords[B, P[A, Pi]][[;; 2]]] - 1, 60]] < 10^-50, {Pi}, {}]]],
    Module[{num},
      num = Numerator[Together[(coords[A, P[B, th]][[3]]) /. toZ]];
      (* θ on B where it pierces A's plane; keep those on A, report on A's parameter. *)
      Cases[Join[2 ArcTan[realRoots[num]], If[Abs[N[coords[A, P[B, Pi]][[3]], 60]] < 10^-50, {Pi}, {}]], tb_ /; Abs[N[(# . # &)[coords[A, P[B, tb]][[;; 2]]] - 1, 60]] < 10^-12 :>
        Module[{q = coords[A, P[B, tb]]}, ArcTan[q[[1]], q[[2]]]]]]];
  ths = Select[ths, inSpan[A, #] &];
  out = Map[Function[ta, Module[{p = P[A, ta], q, tb},
      q = coords[B, p]; tb = ArcTan[q[[1]], q[[2]]];
      If[inSpan[B, tb],
        <|"point" -> v20[p], "tA" -> n20[tOf[A, ta]], "tB" -> n20[tOf[B, tb]],
          "gap" -> n20[Norm[p - P[B, tb]]],
          "sine" -> n20[Norm[Cross[dP[A, ta], dP[B, tb]]]/(Norm[dP[A, ta]] Norm[dP[B, tb]])]|>,
        Nothing]]], ths];
  <|"name" -> pr["name"],
    "a" -> (N /@ KeyDrop[A, If[A["kind"] == "arc", {"axisU", "axisV"}, {}]]),
    "b" -> (N /@ KeyDrop[B, If[B["kind"] == "arc", {"axisU", "axisV"}, {}]]),
    "crossings" -> SortBy[out, #["tA"] &]|>];
ExportString[pairOut /@ pairs /. x_Real /; x == 0 :> 0, "JSON", "Compact" -> True]
