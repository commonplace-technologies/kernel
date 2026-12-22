# References

The published work this kernel builds on. Each entry names the parts of the
kernel that use it. Algorithms are written from their published descriptions;
where a source also printed code, the kernel's code was written from the
mathematics, not from the listing. Third-party code, packages, standards and
test data are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Paper surfaces and differential geometry

- Manfredo P. do Carmo, *Differential Geometry of Curves and Surfaces*
  (Prentice-Hall, 1976), and *Riemannian Geometry* (Birkhäuser, 1992).
  Gaussian curvature, ruled and developable surfaces, the exponential map,
  and Jacobi fields and conjugate points, which show that a geodesic circle
  on a surface with `K ≤ 0` bounds an embedded disc (`GaussianCurvature.ts`,
  `Developability.ts`, `TangentDevelopableMath.ts`, `GeodesicCircle.ts`).
- Dennis R. Shelden, *Digital Surface Representation and the
  Constructibility of Gehry's Architecture* (PhD thesis, Massachusetts
  Institute of Technology, 2002), http://hdl.handle.net/1721.1/16899.
  Paper surfaces: representing a design by the surfaces a sheet material
  can actually take. Chapter VI gives the developability condition on
  ruled surfaces (eqs. VI.4–VI.5), the four canonical developable forms
  and the decomposition into them, and the conditions on (1, 2) Bézier
  patches (eqs. VI.13–VI.15) (`Developability.ts`, `GaussianCurvature.ts`,
  `DevelopableChain.ts`, `Unfold.ts`, `BezierMath.ts`).
- Johann Lang and Otto Röschel, "Developable (1, n)-Bézier surfaces",
  *Computer Aided Geometric Design* 9(4):291–298, 1992. Developability
  conditions on Bézier patches (`BezierMath.ts`).
- Richard L. Bishop, "There is more than one way to frame a curve",
  *American Mathematical Monthly* 82(3):246–251, 1975. Parallel-transport
  frames for sweeps (`Sweep.ts`).
- Wenping Wang, Bert Jüttler, Dayue Zheng and Yang Liu, "Computation of
  rotation minimizing frames", *ACM Transactions on Graphics* 27(1), 2008.
  The double-reflection method for sweep frames (`Sweep.ts`).
- J. Bertrand, "Démonstration d'un théorème de M. Gauss"; C.-F. Diguet,
  "Note de M. Diguet"; V. Puiseux, "Sur le même théorème", *Journal de
  mathématiques pures et appliquées* 13:80–90, 1848. Diguet's note gives
  the area of a small geodesic disc, used as an independent check of
  geodesic circles (`GeodesicCircle.test.ts`).

## Flattening and panels

- Ligang Liu, Lei Zhang, Yin Xu, Craig Gotsman and Steven J. Gortler, "A
  local/global approach to mesh parameterization", *Computer Graphics
  Forum* 27(5):1495–1504, 2008 (Symposium on Geometry Processing).
  As-rigid-as-possible flattening (`Arap.ts`).
- James Glymph, Dennis Shelden, Cristiano Ceccato, Judith Mussel and Hans
  Schober, "A parametric strategy for free-form glass structures using
  quadrilateral planar facets", *Automation in Construction*
  13(2):187–202, 2004. Translation surfaces, whose facets are planar
  quadrilaterals (`PatchFill.ts`).
- Helmut Pottmann, Alexander Schiftner, Pengbo Bo, Heinz Schmiedhofer,
  Wenping Wang, Niccolo Baldassini and Johannes Wallner, "Freeform surfaces
  from single curved panels", *ACM Transactions on Graphics* 27(3), 2008
  (SIGGRAPH 2008). Developable strips whose rulings are conjugate to the
  strip's edge, as in course fitting (`courses/`).
- Jun Mitani and Takeo Igarashi, "Interactive design of planar curved
  folding by reflection", *Pacific Graphics 2011, Short Papers*, 77–81,
  and Dmitry Fuchs and Serge Tabachnikov, *Mathematical Omnibus: Thirty
  Lectures on Classic Mathematics* (American Mathematical Society, 2007),
  Lectures 13 and 15 (paper sheet geometry, and more on paper folding). Curved creases by reflection across a plane
  (`CurvedFold.ts`).
- Dan Julius, Vladislav Kraevoy and Alla Sheffer, "D-Charts:
  quasi-developable mesh segmentation", *Computer Graphics Forum*
  24(3):581–590, 2005 (Eurographics 2005), and Michael Garland, Andrew
  Willmott and Paul S. Heckbert, "Hierarchical face clustering on
  polygonal surfaces", *Proceedings of the 2001 Symposium on Interactive
  3D Graphics*, 49–58. A mesh fitted as paper is split into charts that
  each lie near one plane, cylinder or cone, a cone found as D-Charts
  finds it, by the axis its normals all make one angle with
  (`paperSurface.ts`), and the charts grown by merging the cheapest
  neighboring pair first (`paperCharts.ts`).
- Yuri Boykov, Olga Veksler and Ramin Zabih, "Fast approximate energy
  minimization via graph cuts", *IEEE Transactions on Pattern Analysis
  and Machine Intelligence* 23(11):1222–1239, 2001, and E. A. Dinic,
  "Algorithm for solution of a problem of maximum flow in a network with
  power estimation", *Soviet Mathematics Doklady* 11(5):1277–1280, 1970.
  Seams between fitted pieces as a Potts labeling, solved by
  alpha-expansion over Dinic's maximum flow (`paperBorders.ts`).

## Folding

- Tomohiro Tachi, "Simulation of rigid origami", in *Origami⁴* (A K
  Peters, 2009); "Freeform variations of origami", *Journal for Geometry
  and Graphics* 14(2):203–215, 2010; "Rigid-foldable thick origami", in
  *Origami⁵* (A K Peters/CRC Press, 2011), 253–263. Rigid and freeform
  fold solving and thick panels (`RigidFoldSolver.ts`, `FreeformSolver.ts`,
  `SheetPlate.ts`).
- Erik D. Demaine and Joseph O'Rourke, *Geometric Folding Algorithms:
  Linkages, Origami, Polyhedra* (Cambridge University Press, 2007).
  Kawasaki–Justin and Maekawa–Justin conditions and layer ordering
  (`FoldChecks.ts`, `LayerOrder.ts`).
- Marshall Bern and Barry Hayes, "The complexity of flat origami",
  *Proceedings of the Seventh Annual ACM-SIAM Symposium on Discrete
  Algorithms* (SODA), 175–183, 1996. Global flat-foldability is NP-hard
  (`LayerOrder.ts`).
- Jason S. Ku, *Flat-Folder* (software, MIT license,
  https://github.com/origamimagiro/flat-folder). Taco–taco,
  taco–tortilla and transitivity constraints for layer order
  (`LayerOrder.ts`).
- DIN 6935:2011-10, *Kaltbiegen von Flacherzeugnissen aus Stahl* (cold
  bending of flat rolled steel). Bend allowance with a K-factor
  (`BendAllowance.ts`).

## Boundary representation, topology and arrangements

- Martti Mäntylä, *An Introduction to Solid Modeling* (Computer Science
  Press, 1988). The half-edge structure, Euler operators and the
  Euler–Poincaré invariant the validator checks (`HalfEdgeMesh.ts`,
  `MeshValidator.ts`).
- Kevin Weiler, *Topological Structures for Geometric Modeling* (PhD
  thesis, Rensselaer Polytechnic Institute, 1986), and "The radial edge
  structure: a topological representation for non-manifold geometric
  modeling", in M. Wozny, H. McLaughlin and J. Encarnação (eds.),
  *Geometric Modeling for CAD Applications* (North-Holland, 1988), 3–36.
  The ring of faces around an edge (`RadialEdgeOps.ts`).
- E. Levent Gürsöz, Young Choi and Fritz B. Prinz, "Vertex-based
  representation of non-manifold boundaries", in M. Wozny, J. Turner and
  K. Preiss (eds.), *Geometric Modeling for Product Engineering*
  (North-Holland, 1990); Yasushi Yamaguchi and Fumihiko Kimura,
  "Nonmanifold topology based on coupling entities", *IEEE Computer
  Graphics and Applications* 15(1):42–50, 1995; Sang Hun Lee and Kunwoo
  Lee, "Partial entity structure: a compact non-manifold boundary
  representation based on partial topological entities", *Proceedings of
  the Sixth ACM Symposium on Solid Modeling and Applications*, 159–170,
  2001. Non-manifold boundary structures the radial ring draws on
  (`RadialEdgeOps.ts`).
- Mark de Berg, Otfried Cheong, Marc van Kreveld and Mark Overmars,
  *Computational Geometry: Algorithms and Applications* (3rd ed., Springer,
  2008). Planar arrangements and face detection (`Arrangement2D.ts`,
  `FaceDetection.ts`).
- David Kurmann, "Sculptor: a tool for intuitive architectural design",
  *CAAD Futures 1995* (Singapore, 1995); David Kurmann, Nathanea Elte and
  Maia Engeli, "Real-time modeling with architectural space", in R. Junge
  (ed.), *CAAD Futures 1997* (Kluwer, 1997), 809–819; David Kurmann,
  "Sculptor: how to design space?", *CAADRIA 1998*, 317–326. Solid and
  void as attributes of objects, a void cutting the solids it meets
  (`LiveComposer.ts`).

## Exact predicates and Booleans

- Jonathan Richard Shewchuk, "Adaptive precision floating-point arithmetic
  and fast robust geometric predicates", *Discrete & Computational
  Geometry* 18(3):305–363, 1997. Expansion arithmetic and the adaptive
  `orient2d`, `orient3d`, `incircle` and `insphere` (`ExactArithmetic.ts`,
  `ExactPredicates.ts`).
- William C. Thibault and Bruce F. Naylor, "Set operations on polyhedra
  using binary space partitioning trees", *Computer Graphics (SIGGRAPH
  '87)* 21(4):153–162, 1987. The BSP Boolean (`packages/kernel/src/core/bsp/`).
- Alec Jacobson, Ladislav Kavan and Olga Sorkine-Hornung, "Robust
  inside-outside segmentation using generalized winding numbers", *ACM
  Transactions on Graphics* 32(4), 2013 (SIGGRAPH 2013); Gavin Barill,
  Neil G. Dickson, Ryan Schmidt, David I. W. Levin and Alec Jacobson,
  "Fast winding numbers for soups and clouds", *ACM Transactions on
  Graphics* 37(4), 2018 (SIGGRAPH 2018). Inside/outside tests
  (`VolumeClassifier.ts`).
- Yuri Boykov and Vladimir Kolmogorov, "An experimental comparison of
  min-cut/max-flow algorithms for energy minimization in vision", *IEEE
  Transactions on Pattern Analysis and Machine Intelligence*
  26(9):1124–1137, 2004; Vladimir Kolmogorov and Ramin Zabih, "What energy
  functions can be minimized via graph cuts?", *IEEE TPAMI*
  26(2):147–159, 2004; Peter L. Hammer, Pierre Hansen and Bruno Simeone,
  "Roof duality, complementation and persistency in quadratic 0–1
  optimization", *Mathematical Programming* 28(2):121–155, 1984; Endre
  Boros and Peter L. Hammer, "Pseudo-Boolean optimization", *Discrete
  Applied Mathematics* 123(1–3):155–225, 2002; Vladimir Kolmogorov and
  Carsten Rother, "Minimizing nonsubmodular functions with graph cuts — a
  review", *IEEE TPAMI* 29(7):1274–1279, 2007. Binary labeling
  (`BinaryLabeling.ts`).

## Curves, surfaces and intersections

- Les Piegl and Wayne Tiller, *The NURBS Book* (2nd ed., Springer, 1997);
  Carl de Boor, "On calculating with B-splines", *Journal of Approximation
  Theory* 6(1):50–62, 1972, and *A Practical Guide to Splines* (Springer,
  1978); Maurice G. Cox, "The numerical evaluation of B-splines", *IMA
  Journal of Applied Mathematics* 10(2):134–149, 1972. B-spline basis
  functions and their derivatives (`NurbsCore.ts`).
- Gerald Farin, *Curves and Surfaces for CAGD: A Practical Guide* (5th
  ed., Morgan Kaufmann, 2002). Bézier and rational Bézier curves, the de
  Casteljau algorithm, conics as rational Béziers (`BezierMath.ts`).
- Hee-Seok Heo, Myung-Soo Kim and Gershon Elber, "The intersection of two
  ruled surfaces", *Computer-Aided Design* 31(1):33–50, 1999
  (`RuledRuledIntersection.ts`).
- Rida T. Farouki and C. Andrew Neff, "Analytic properties of plane offset
  curves", *Computer Aided Geometric Design* 7(1–4):83–99, 1990, and
  "Algebraic properties of plane offset curves", ibid. 101–127. The offset
  of an ellipse is not an ellipse, so an elliptic cylinder is not offset
  (`PlaneResolveFrames.ts`).
- Shinji Umeyama, "Least-squares estimation of transformation parameters
  between two point patterns", *IEEE TPAMI* 13(4):376–380, 1991
  (`RevolutionReconcile.ts`).

## Numerical methods and computational geometry

- Georges Pólya, "Sur un algorithme toujours convergent pour obtenir les
  polynômes de meilleure approximation de Tchebychef pour une fonction
  continue quelconque", *Comptes rendus de l'Académie des sciences*
  157:840–843, 1913. The Pólya algorithm: the best fit in the p-th power
  of the distances tends to the minimax fit as p grows (`stlMinimax.ts`).
- Urs Ramer, "An iterative procedure for the polygonal approximation of
  plane curves", *Computer Graphics and Image Processing* 1(3):244–256,
  1972, and David H. Douglas and Thomas K. Peucker, "Algorithms for the
  reduction of the number of points required to represent a digitized
  line or its caricature", *The Canadian Cartographer* 10(2):112–122,
  1973. Ramer–Douglas–Peucker thinning: a run is split at the point
  farthest from its chord until every point lies within the tolerance
  (`paperStraighten.ts`, `paperWeld.ts`).
- I. Kåsa, "A circle fitting procedure and its error analysis", *IEEE
  Transactions on Instrumentation and Measurement* 25(1):8–14, 1976.
  Kåsa's algebraic circle fit, a least-squares fit linear in the center
  and the squared radius (`stlMath.ts`, `stlFit.ts`, `paperSurface.ts`).
- Jukka Jylänki, "A thousand ways to pack the bin: a practical approach to
  two-dimensional rectangle bin packing" (2010). MaxRects with best
  short-side fit (`PaperLayout.ts`).
- Godfried T. Toussaint, "Solving geometric problems with the rotating
  calipers", *Proceedings of IEEE MELECON '83* (Athens, 1983); Herbert
  Freeman and Ruth Shapira, "Determining the minimum-area encasing
  rectangle for an arbitrary closed curve", *Communications of the ACM*
  18(7):409–413, 1975. The smallest bounding rectangle of a part
  (`PaperLayout.ts`).
- Ivan E. Sutherland and Gary W. Hodgman, "Reentrant polygon clipping",
  *Communications of the ACM* 17(1):32–42, 1974. Convex clipping
  (`LayerOrder.ts`, `PlateContact.ts`, `ContactSweep.ts`,
  `RuledStripTrim.ts`).
- Martin E. Newell's polygon normal, as given in Ivan E. Sutherland, Robert
  F. Sproull and Robert A. Schumacker, "A characterization of ten
  hidden-surface algorithms", *ACM Computing Surveys* 6(1):1–55, 1974.
- John Amanatides and Andrew Woo, "A fast voxel traversal algorithm for
  ray tracing", *Eurographics '87*, 1987. Grid ray walks (`rayWalk.ts`).
- Tomas Möller and Ben Trumbore, "Fast, minimum storage ray-triangle
  intersection", *Journal of Graphics Tools* 2(1):21–28, 1997
  (`PlanarFaceRaycast.ts`); Tomas Möller, "A fast triangle-triangle
  intersection test", *Journal of Graphics Tools* 2(2):25–30, 1997
  (`PanelContact.ts`).
- Martin Held, "FIST: fast industrial-strength triangulation of polygons",
  *Algorithmica* 30(4):563–596, 2001. Ear-clipping triangulation, used
  through `earcut`.
- D. A. Dunavant, "High degree efficient symmetrical Gaussian quadrature
  rules for the triangle", *International Journal for Numerical Methods in
  Engineering* 21(6):1129–1148, 1985. Independent area checks in the tests
  (`DevelopedCircleCrossing.testutil.ts`, `TorsalDecal.testutil.ts`).
- Ernst Hairer, Syvert P. Nørsett and Gerhard Wanner, *Solving Ordinary
  Differential Equations I: Nonstiff Problems* (2nd ed., Springer, 1993).
  Runge–Kutta steps with step-doubling error control (`GeodesicCircle.ts`).
- Lewis F. Richardson, "The approximate arithmetical solution by finite
  differences of physical problems involving differential equations, with
  an application to the stresses in a masonry dam", *Philosophical
  Transactions of the Royal Society A* 210:307–357, 1911. Richardson
  extrapolation (`FaceArea.ts`, `StripSplit.ts`).
- Kenneth Levenberg, "A method for the solution of certain non-linear
  problems in least squares", *Quarterly of Applied Mathematics*
  2(2):164–168, 1944; Donald W. Marquardt, "An algorithm for least-squares
  estimation of nonlinear parameters", *Journal of the Society for
  Industrial and Applied Mathematics* 11(2):431–441, 1963
  (`CurveSurfaceSolve.ts`, `FaceFaceIntersection.ts`).
- André-Louis Cholesky's factorization, published by Benoît, "Note sur une
  méthode de résolution des équations normales…", *Bulletin géodésique*
  2:67–77, 1924 (the STEP reader's offset-surface fit,
  `stepOffsetSurface.ts`).
- J. Kiefer, "Sequential minimax search for a maximum", *Proceedings of
  the American Mathematical Society* 4(3):502–506, 1953. Golden-section
  search (`MaterialStrain.ts`, `ConeTipDevelopment.ts`).
- M. Dowell and P. Jarratt, "A modified regula falsi method for computing
  the root of an equation", *BIT* 11(2):168–174, 1971. The Illinois
  method (`DevelopedArcCrossing.ts`, `GeodesicArcCrossing.ts`).
- Richard P. Brent, "An improved Monte Carlo factorization algorithm",
  *BIT* 20(2):176–184, 1980. Brent's cycle detection, which bounds a walk
  round a corrupt vertex ring (`VertexRingWalk.ts`).
- Tommy Ettinger's mulberry32 generator (2017, public domain), used to
  shuffle test inputs reproducibly.

## Materials

- APA – The Engineered Wood Association, *Bending Plywood*, Form TT-003A
  (2007). Minimum bending radii for plywood (`materials/plywood.json`).
