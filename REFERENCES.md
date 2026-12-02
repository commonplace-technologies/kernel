# References

The published work this kernel builds on. Each entry names the parts of the
kernel it informs. Algorithms are written from their published descriptions;
where a source also printed code, the kernel's code was written from the
mathematics, not from the listing. Third-party code, packages, standards and
test data are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Entries marked † have had their volume and page details checked against the
publisher's or an index's record. The others are cited as they are commonly
given and are being checked before the 0.1 release.

## Paper surfaces and differential geometry

- Gaspard Monge, *Géométrie descriptive* (1799). Developable and ruled
  surfaces and their rulings; the descriptive geometry every flat pattern in
  the kernel rests on.
- Manfredo P. do Carmo, *Differential Geometry of Curves and Surfaces*
  (Prentice-Hall, 1976), and *Riemannian Geometry* (Birkhäuser, 1992).
  Gaussian curvature, ruled and developable surfaces, the exponential map
  and Jacobi fields (`GaussianCurvature.ts`, `Developability.ts`,
  `GeodesicCircle.ts`).
- Dennis R. Shelden, *Digital Surface Representation and the
  Constructibility of Gehry's Architecture* (PhD thesis, Massachusetts
  Institute of Technology, 2002). Paper surfaces: representing a design by
  the surfaces a sheet material can actually take.
- J. Lang and O. Röschel, "Developable (1, n)-Bézier surfaces", *Computer
  Aided Geometric Design* 9(4), 1992. Developability conditions on Bézier
  patches.
- Richard L. Bishop, "There is more than one way to frame a curve",
  *American Mathematical Monthly* 82(3), 1975. Parallel-transport frames
  for sweeps.
- Wenping Wang, Bert Jüttler, Dayue Zheng and Yang Liu, "Computation of
  rotation minimizing frames", *ACM Transactions on Graphics* 27(1), 2008.
  The double-reflection method for sweep frames.
- J. Bertrand, C.-F. Diguet and V. Puiseux (1848). The area of a small
  geodesic disc, used as an independent check of geodesic circles.
- Élie Cartan and Jacques Hadamard: the Cartan–Hadamard theorem, why a
  surface with `K ≤ 0` has no conjugate points for the geodesic circle.

## Architectural geometry and flattening

- Helmut Pottmann, Andreas Asperl, Michael Hofer and Axel Kilian,
  *Architectural Geometry* (Bentley Institute Press, 2007).
- Yang Liu, Helmut Pottmann, Johannes Wallner, Yong-Liang Yang and Wenping
  Wang, "Geometric modeling with conical meshes and developable surfaces",
  *ACM Transactions on Graphics* 25(3), SIGGRAPH 2006.
- Helmut Pottmann, Alexander Schiftner, Pengbo Bo, Heinz Schmiedhofer,
  Wenping Wang, Niccolo Baldassini and Johannes Wallner, "Freeform surfaces
  from single curved panels", *ACM Transactions on Graphics* 27(3),
  SIGGRAPH 2008. Approximating a surface by developable strips
  (`StripSplit.ts`, course fitting).
- James Glymph, Dennis Shelden, Cristiano Ceccato, Judith Mussel and Hans
  Schober, "A parametric strategy for freeform glass structures using
  quadrilateral planar facets", *Automation in Construction* 13(2), 2004.
  Translation surfaces and planar quads.
- Kenneth Rose, Alla Sheffer, Jamie Wither, Marie-Paule Cani and Boris
  Thibert, "Developable surfaces from arbitrary sketched boundaries",
  *Symposium on Geometry Processing*, 2007. Whether a developable surface
  spans two boundary curves.
- Ligang Liu, Lei Zhang, Yin Xu, Craig Gotsman and Steven J. Gortler, "A
  local/global approach to mesh parameterization", *Symposium on Geometry
  Processing*, 2008. As-rigid-as-possible flattening (`Arap.ts`).
- Jun Mitani and Hiromasa Suzuki, "Making papercraft toys from meshes using
  strip-based approximate unfolding", *ACM Transactions on Graphics* 23(3),
  SIGGRAPH 2004.
- Jun Mitani and Takeo Igarashi, "Interactive design of planar curved
  folding by reflection", *Pacific Graphics 2011, Short Papers*, 77–81, and
  Dmitry Fuchs and Serge Tabachnikov, *Mathematical Omnibus* (American
  Mathematical Society, 2007), the lecture on paper sheets. Curved creases
  by reflection across a plane (`CurvedFold.ts`).
- Chengcheng Tang, Xiang Sun, Alexandra Gomes, Johannes Wallner and Helmut
  Pottmann, "Form-finding with polyhedral meshes made simple", *ACM
  Transactions on Graphics* 33(4), SIGGRAPH 2014; Sofien Bouaziz, Mario
  Deuss, Yuliy Schwartzburg, Thibaut Weise and Mark Pauly, "Shape-up: shaping
  discrete geometry with projections", *Symposium on Geometry Processing*,
  2012. Planarity-constrained solves (`PlaneResolve.ts`).
- Kokichi Sugihara, *Machine Interpretation of Line Drawings* (MIT Press,
  1986). When a set of face planes is realizable.

## Folding

- Tomohiro Tachi, "Simulation of rigid origami", *Origami⁴* (4OSME), 2009;
  "Freeform variations of origami", *Journal for Geometry and Graphics*
  14(2), 2010; "Rigid-foldable thick origami", *Origami⁵* (5OSME), 2011.
  Rigid and freeform fold solving and thick panels (`RigidFoldSolver.ts`,
  `FreeformSolver.ts`, `SheetPlate.ts`).
- Yan Chen, Rui Peng and Zhong You, "Origami of thick panels", *Science*
  349(6246), 2015.
- Erik D. Demaine and Joseph O'Rourke, *Geometric Folding Algorithms:
  Linkages, Origami, Polyhedra* (Cambridge University Press, 2007).
  Kawasaki–Justin and Maekawa–Justin conditions and layer ordering
  (`FoldChecks.ts`, `LayerOrder.ts`).
- Marshall Bern and Barry Hayes, "The complexity of flat origami",
  *Proceedings of SODA*, 1996. Global flat-foldability is NP-hard.
- Jason S. Ku, *Flat-Folder* (software and notes). Taco–taco,
  taco–tortilla and transitivity constraints for layer order.
- Sheet-metal bend allowance with a K-factor, as given in DIN 6935 and
  sheet-metal handbooks (`BendAllowance.ts`).

## Boundary representation, topology and arrangements

- Bruce G. Baumgart, *Winged Edge Polyhedron Representation* (Stanford AI
  Memo AIM-179, 1972).
- Martti Mäntylä, *An Introduction to Solid Modeling* (Computer Science
  Press, 1988). Euler operators and the Euler–Poincaré invariant the
  validator checks.
- Kevin Weiler, "Edge-based data structures for solid modeling in
  curved-surface environments", *IEEE Computer Graphics and Applications*
  5(1), 1985; *Topological Structures for Geometric Modeling* (PhD thesis,
  Rensselaer Polytechnic Institute, 1986); "The radial edge structure", in
  *Geometric Modeling for CAD Applications* (North-Holland, 1988).
  (`HalfEdgeMesh.ts`, `RadialEdgeOps.ts`)
- E. Levent Gürsöz, Young Choi and Fritz B. Prinz, "Vertex-based
  representation of non-manifold boundaries", in *Geometric Modeling for
  Product Engineering* (North-Holland, 1990).
- Hiroshi Masuda, "Topological operators and Boolean operations for
  complex-based nonmanifold geometric models", *Computer-Aided Design*
  25(2):119–129, 1993. †
- Yasushi Yamaguchi and Fumihiko Kimura, "Nonmanifold topology based on
  coupling entities", *IEEE Computer Graphics and Applications*
  15(1):42–50, 1995. †
- Sang Hun Lee and Kunwoo Lee, "Partial entity structure: a compact
  non-manifold boundary representation based on partial topological
  entities", *Proceedings of the 6th ACM Symposium on Solid Modeling and
  Applications*, 2001 † (venue); journal version in *Journal of Computing
  and Information Science in Engineering* 1(4):356–365, 2001.
- Mark de Berg, Otfried Cheong, Marc van Kreveld and Mark Overmars,
  *Computational Geometry: Algorithms and Applications* (3rd ed., Springer,
  2008). Planar arrangements (`Arrangement2D.ts`).
- John D. Hobby, "Practical segment intersection with finite precision
  output", *Computational Geometry* 13(4), 1999.
- David Kurmann, Sculptor (ETH Zurich; CAAD Futures 1995 and 1997,
  CAADRIA 1998). Solid and void as attributes of objects, a void cutting
  the solids it meets (`LiveComposer.ts`).

## Exact predicates and Booleans

- Jonathan Richard Shewchuk, "Adaptive precision floating-point arithmetic
  and fast robust geometric predicates", *Discrete & Computational
  Geometry* 18(3):305–363, 1997. Expansion arithmetic and the adaptive
  `orient2d`, `orient3d`, `incircle` and `insphere` (`ExactArithmetic.ts`,
  `ExactPredicates.ts`).
- William C. Thibault and Bruce F. Naylor, "Set operations on polyhedra
  using binary space partitioning trees", *Computer Graphics (SIGGRAPH
  '87)* 21(4), 1987. The BSP Boolean (`src/core/bsp/`).
- Alec Jacobson, Ladislav Kavan and Olga Sorkine-Hornung, "Robust
  inside-outside segmentation using generalized winding numbers", *ACM
  Transactions on Graphics* 32(4), SIGGRAPH 2013; Gavin Barill, Neil G.
  Dickson, Ryan Schmidt, David I. W. Levin and Alec Jacobson, "Fast winding
  numbers for soups and clouds", *ACM Transactions on Graphics* 37(4),
  SIGGRAPH 2018. Inside/outside tests (`VolumeClassifier.ts`,
  `SelfUnion.ts`).
- Yuri Boykov and Vladimir Kolmogorov, "An experimental comparison of
  min-cut/max-flow algorithms for energy minimization in vision", *IEEE
  Transactions on Pattern Analysis and Machine Intelligence* 26(9), 2004;
  Vladimir Kolmogorov and Ramin Zabih, "What energy functions can be
  minimized via graph cuts?", *IEEE TPAMI* 26(2), 2004; Peter L. Hammer,
  Pierre Hansen and Bruno Simeone, "Roof duality, complementation and
  persistency in quadratic 0–1 optimization", *Mathematical Programming*
  28, 1984; Endre Boros and Peter L. Hammer, "Pseudo-Boolean optimization",
  *Discrete Applied Mathematics* 123, 2002; Vladimir Kolmogorov and Carsten
  Rother, "Minimizing nonsubmodular functions with graph cuts — a review",
  *IEEE TPAMI* 29(7), 2007. Binary labeling (`BinaryLabelling.ts`).

## Curves, surfaces and intersections

- Les Piegl and Wayne Tiller, *The NURBS Book* (2nd ed., Springer, 1997);
  Carl de Boor, "On calculating with B-splines", *Journal of Approximation
  Theory* 6, 1972; Maurice G. Cox, "The numerical evaluation of B-splines",
  *IMA Journal of Applied Mathematics* 10, 1972. B-spline basis functions
  and their derivatives (`NurbsCore.ts`).
- Gerald Farin, *Curves and Surfaces for CAGD* (5th ed., Morgan Kaufmann,
  2002). Bézier and rational Bézier curves; conics as rational Béziers.
- Paul de Casteljau and Pierre Bézier: the de Casteljau algorithm and
  Bézier curves (`BezierMath.ts`).
- Hee-Seok Heo, Myung-Soo Kim and Gershon Elber, "The intersection of two
  ruled surfaces", *Computer-Aided Design* 31(1):33–50, 1999. †
  (`RuledRuledIntersection.ts`)
- Joshua Z. Levin, "A parametric algorithm for drawing pictures of solid
  objects composed of quadric surfaces", *Communications of the ACM*
  19(10), 1976. Quadric–quadric intersection.
- Nicholas M. Patrikalakis and Takashi Maekawa, *Shape Interrogation for
  Computer Aided Design and Manufacturing* (Springer, 2002).
- Robert E. Barnhill and Scott N. Kersey, "A marching method for parametric
  surface/surface intersection", *Computer Aided Geometric Design* 7, 1990.
- Apollonius of Perga, *Conics*; David Rytz von Brugg's axis construction.
  Conjugate semi-diameters of an ellipse (`EllipseMath.ts`).
- Rida T. Farouki and C. Andrew Neff, "Analytic properties of plane offset
  curves", *Computer Aided Geometric Design* 7(1–4):83–99, 1990, and
  "Algebraic properties of plane offset curves", ibid. 101–127. † The
  offset of a conic is not a conic.
- David Eberly, "Distance from a point to an ellipse, an ellipsoid, or a
  hyperellipsoid" (Geometric Tools, 2013, revised 2020).
- B. C. Carlson, "Numerical computation of real or complex elliptic
  integrals", *Numerical Algorithms* 10:13–26, 1995. † Ellipse arc length.
- Shinji Umeyama, "Least-squares estimation of transformation parameters
  between two point patterns", *IEEE TPAMI* 13(4), 1991.

## Offsets and direct face editing

- Jarek R. Rossignac and Aristides A. G. Requicha, "Offsetting operations in
  solid modelling", *Computer Aided Geometric Design* 3(2), 1986.
- Oswin Aichholzer, Franz Aurenhammer, David Alberts and Bernd Gärtner, "A
  novel type of skeleton for polygons", *Journal of Universal Computer
  Science* 1(12), 1995; Gill Barequet, David Eppstein, Michael T. Goodrich
  and Amir Vaxman, "Straight skeletons of three-dimensional polyhedra",
  *ESA*, 2008.

## Numerical methods and computational geometry

- Jukka Jylänki, "A thousand ways to pack the bin: a practical approach to
  two-dimensional rectangle bin packing" (2010). MaxRects with best
  short-side fit (`PaperLayout.ts`).
- Godfried T. Toussaint, "Solving geometric problems with the rotating
  calipers", *Proceedings of IEEE MELECON*, 1983; Herbert Freeman and Ruth
  Shapira, "Determining the minimum-area encasing rectangle for an arbitrary
  closed curve", *Communications of the ACM* 18(7), 1975.
  (`PaperLayout.ts`)
- D. A. Dunavant, "High degree efficient symmetrical Gaussian quadrature
  rules for the triangle", *International Journal for Numerical Methods in
  Engineering* 21(6), 1985. Quadrature on triangles (`TrimmedPatch.ts`,
  `FaceArea.ts`).
- Brian Mirtich, "Fast and accurate computation of polyhedral mass
  properties", *Journal of Graphics Tools* 1(2), 1996. Mass properties by
  the divergence theorem (`MassProperties.ts`, `SurfaceMoments.ts`).
- Martin E. Newell's polygon normal, as given in Ivan E. Sutherland, Robert
  F. Sproull and Robert A. Schumacker, "A characterization of ten
  hidden-surface algorithms", *ACM Computing Surveys* 6(1), 1974.
- John Amanatides and Andrew Woo, "A fast voxel traversal algorithm for ray
  tracing", *Eurographics*, 1987. Grid ray walks (`src/core/spatial/`).
- Tomas Möller and Ben Trumbore, "Fast, minimum storage ray-triangle
  intersection", *Journal of Graphics Tools* 2(1), 1997.
- Martin Held, "FIST: fast industrial-strength triangulation of polygons",
  *Algorithmica* 30(4), 2001. Ear-clipping triangulation, used through
  `earcut`.
- Ernst Hairer, Syvert P. Nørsett and Gerhard Wanner, *Solving Ordinary
  Differential Equations I* (2nd ed., Springer, 1993). Runge–Kutta steps
  with step-doubling error control.
- Lewis F. Richardson, "The approximate arithmetical solution by finite
  differences of physical problems…", *Philosophical Transactions of the
  Royal Society A* 210, 1911. Richardson extrapolation.
- William Kahan, "Further remarks on reducing truncation errors",
  *Communications of the ACM* 8(1), 1965. Compensated summation.
- Kenneth Levenberg, "A method for the solution of certain non-linear
  problems in least squares", *Quarterly of Applied Mathematics* 2, 1944;
  Donald W. Marquardt, "An algorithm for least-squares estimation of
  nonlinear parameters", *Journal of the Society for Industrial and
  Applied Mathematics* 11(2), 1963.
- André-Louis Cholesky's factorization (published by Benoît, 1924).
- Richard P. Brent, *Algorithms for Minimization without Derivatives*
  (Prentice-Hall, 1973), and J. Kiefer, "Sequential minimax search for a
  maximum", *Proceedings of the AMS* 4, 1953. Golden-section search;
  bracketed root finding.
- M. Dowell and P. Jarratt, "A modified regula falsi method for computing
  the root of an equation", *BIT* 11, 1971. The Illinois method.
- Tommy Ettinger's mulberry32 generator (public domain), used to shuffle
  test inputs reproducibly.

## Materials

- APA – The Engineered Wood Association, *Engineered Wood Construction
  Guide*. Minimum bending radii for plywood.
