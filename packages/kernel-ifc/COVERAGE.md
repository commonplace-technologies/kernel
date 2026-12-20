# kernel-ifc: what it reads

Every geometry entity in IFC2x3, IFC4 and IFC 4.3 (each concrete subtype of `IfcRepresentationItem` and `IfcProfileDef`, 177 in all), and what `readIfc` does with it. Generated from `packages/kernel-ifc/src/ifcCoverage.ts`, which a test holds to the schemas' list and to the reader's code; do not edit by hand.

- **Corpus files** counts the 103 files of the IFC corpus suite that hold the entity (`test-models/corpus/ifc`).
- **RV 4.3** marks the entities buildingSMART's rule IFC430 does not list as outside the IFC 4.3 Reference View, the narrowest exchange it certifies.

| | Entities |
|---|---|
| Read exactly | 27 |
| Read as the faces the file gives | 7 |
| Read inside the items above | 87 |
| Not read yet | 20 |
| Not body geometry | 36 |

Files that break one of buildingSMART's normative rules are read as `packages/kernel-ifc/src/ifcRules.ts` says, and each break is counted by its rule code in `stats.rules`.

## Read exactly

Body items read as the file states them: flat faces stay flat and arcs stay arcs.

| Entity | Schemas | Corpus files | RV 4.3 | Note |
|---|---|---:|:---:|---|
| `IfcExtrudedAreaSolid` | 2x3, 4, 4.3 | 35 |  | Any profile below; slanted extrusions too. A side on an ellipse, a B-spline or a Bézier curve is the ruled NURBS face over its rational Bézier spans; arcs under an uneven scale are ellipses' arcs, held so. |
| `IfcMappedItem` | 2x3, 4, 4.3 | 28 | ● | Mapped at its transformation, uneven scales included. |
| `IfcGeometricCurveSet` | 2x3, 4, 4.3 | 10 | ● | As IfcGeometricSet. |
| `IfcGeometricSet` | 2x3, 4, 4.3 | 10 | ● | As a body: its curves as detached wires (lines and arcs, a closed flat curve left unfilled) and its points as point marks, each tagged with its entity. Surfaces in it are refused. |
| `IfcAdvancedBrep` | 4, 4.3 | 8 |  | By the STEP reader's B-rep code: faces on planes, cylinders, spheres, tori and B-spline surfaces. An edge whose pcurve is its master is read by its 3D curve, checked on its faces. Refused mirrored or under an uneven scale. |
| `IfcBooleanClippingResult` | 2x3, 4, 4.3 | 3 |  | As IfcBooleanResult. |
| `IfcBooleanResult` | 2x3, 4, 4.3 | 3 |  | Difference only; the cut is made by the kernel's Boolean after the build. |
| `IfcCsgSolid` | 2x3, 4, 4.3 | 3 |  | Its tree: one primitive, or a Boolean difference of them. |
| `IfcPolygonalBoundedHalfSpace` | 2x3, 4, 4.3 | 3 |  | As the second operand of a difference, bounded by a polyline. |
| `IfcAxis2PlacementLinear` | 4.3 | 2 |  | An element placed along an alignment: x along the curve's tangent, z square to it in the upright plane through it, Axis and RefDirection turned in that frame. Refused on a distance given as a parameter value, or the pre-release (IFC 4.3 RC) form. |
| `IfcBlock` | 2x3, 4, 4.3 | 2 |  | Flat faces, from the corner at its position. |
| `IfcExtrudedAreaSolidTapered` | 4, 4.3 | 2 |  | Its end profile the start one scaled about a point: flat sides, an arc's side the ruled face between two parallel arcs, and a spline's the ruled NURBS face between its two spans. |
| `IfcHalfSpaceSolid` | 2x3, 4, 4.3 | 2 |  | As the second operand of a difference. |
| `IfcRevolvedAreaSolid` | 2x3, 4, 4.3 | 2 |  | Straight pieces clear of the axis as cylinders, cones and flat rings; a profile with an arc (a torus), or one reaching its axis, turned by the kernel's revolve, its holes cut by the exact Boolean. |
| `IfcSweptDiskSolid` | 2x3, 4, 4.3 | 2 | ● | A circle or a ring swept along lines and arcs by the kernel's path sweep; bends are exact tori. A sharp corner is mitered (the two bars cut back to the plane that halves it and joined); a closed directrix is swept as two halves joined, a whole circle turned into a torus. A bend tighter than the disk, or StartParam and EndParam short of the whole curve, are refused. |
| `IfcRightCircularCone` | 2x3, 4, 4.3 | 1 |  | Its meridian turned by the kernel's revolve: an exact cone. Refused under an uneven scale. |
| `IfcRightCircularCylinder` | 2x3, 4, 4.3 | 1 |  | A circle extruded: an exact cylinder. |
| `IfcSurfaceCurveSweptAreaSolid` | 2x3, 4, 4.3 | 1 |  | The profile swept where it stands by the kernel's path sweep along lines and arcs, its x the plane's normal (as IfcOpenShell reads it); a closed directrix as two halves joined, holes swept and cut out. Refused on a reference surface other than a plane, a directrix off it, a profile curved other than as a circle's arc, or StartParam and EndParam short of the whole curve. Along an alignment curve (a gradient or segmented reference curve, or curve segments), each profile corner runs along an edge fitted as cubic pieces within the file's precision (counted, and said in the ledger), the faces between them ruled, from StartParam to EndParam as distances along; where the directrix turns at a joint (a grade change with no vertical curve), one solid either side, each ending square to its own tangent. Profiles with curved pieces are refused there. |
| `IfcAdvancedBrepWithVoids` | 4, 4.3 |  |  | As IfcAdvancedBrep, its voids inner shells. |
| `IfcBoxedHalfSpace` | 2x3, 4, 4.3 |  |  | As the second operand of a difference, as its half-space: the enclosure only bounds where it is evaluated. |
| `IfcDirectrixDerivedReferenceSweptAreaSolid` | 4.3 |  |  | As IfcFixedReferenceSweptAreaSolid: along lines and arcs the directrix carries no tangent plane, so nothing is added to the fixed reference. Along a segmented reference curve the profile also turns about the tangent as far as the cant has rolled since the directrix's start, as IFC 4.3 defines it (IfcOpenShell 0.9 takes the directrix's own left as the profile's x instead). |
| `IfcFixedReferenceSweptAreaSolid` | 4, 4.3 |  |  | The profile swept where it stands by the kernel's path sweep along lines and arcs, its x the fixed reference made square to the directrix; a closed directrix as two halves joined, holes swept and cut out. Refused where carrying the profile without rolling would turn it away from the fixed reference, on a profile curved other than as a circle's arc, or StartParam and EndParam short of the whole curve. Along an alignment curve (a gradient or segmented reference curve, or curve segments), each profile corner runs along an edge fitted as cubic pieces within the file's precision (counted, and said in the ledger), the faces between them ruled, from StartParam to EndParam as distances along; where the directrix turns at a joint (a grade change with no vertical curve), one solid either side, each ending square to its own tangent. Profiles with curved pieces are refused there. |
| `IfcRectangularPyramid` | 2x3, 4, 4.3 |  |  | Flat faces, the apex above the middle of the base. |
| `IfcSectionedSolidHorizontal` | 4.3 |  |  | Sections along a directrix (an alignment curve, or lines and arcs), standing upright, interpolated linearly between them as IfcOpenShell builds them. Each section corner runs along an edge fitted as cubic pieces within the file's precision (counted, and said in the ledger); between two edges the face is ruled, as the file's straight section pieces make it. Where the directrix turns at a joint, one solid either side. Sections with curved pieces are refused. |
| `IfcSectionedSurface` | 4.3 |  |  | As IfcSectionedSolidHorizontal, with open sections: an open shell. |
| `IfcSphere` | 2x3, 4, 4.3 |  |  | Its meridian turned by the kernel's revolve: an exact sphere. Refused under an uneven scale. |
| `IfcSweptDiskSolidPolygonal` | 4, 4.3 |  |  | Its corners rounded by the fillet radius, then as IfcSweptDiskSolid. |

## Read as the faces the file gives

Faceted bodies: each face as written, or as triangles over its own points where it is not flat (rule BRP003).

| Entity | Schemas | Corpus files | RV 4.3 | Note |
|---|---|---:|:---:|---|
| `IfcFacetedBrep` | 2x3, 4, 4.3 | 13 | ● |  |
| `IfcPolygonalFaceSet` | 4, 4.3 | 13 | ● |  |
| `IfcTriangulatedFaceSet` | 4, 4.3 | 13 | ● |  |
| `IfcFaceBasedSurfaceModel` | 2x3, 4, 4.3 | 11 |  |  |
| `IfcShellBasedSurfaceModel` | 2x3, 4, 4.3 | 10 |  |  |
| `IfcTriangulatedIrregularNetwork` | 4.3 | 9 |  | Triangles the file flags as holes or voids left out; breaklines kept as edges, even between flat neighbors. |
| `IfcFacetedBrepWithVoids` | 2x3, 4, 4.3 |  |  | Each void's solid cut from the outer one by the exact Boolean. |

## Read inside the items above

Profiles, curves, points, placements and the topology of faceted bodies, read where an item above uses them.

| Entity | Schemas | Corpus files | RV 4.3 | Note |
|---|---|---:|:---:|---|
| `IfcAxis2Placement3D` | 2x3, 4, 4.3 | 103 | ● |  |
| `IfcCartesianPoint` | 2x3, 4, 4.3 | 103 | ● |  |
| `IfcDirection` | 2x3, 4, 4.3 | 101 | ● |  |
| `IfcCartesianPointList3D` | 4, 4.3 | 42 | ● |  |
| `IfcPolyline` | 2x3, 4, 4.3 | 39 | ● |  |
| `IfcFaceOuterBound` | 2x3, 4, 4.3 | 32 |  |  |
| `IfcCartesianTransformationOperator3D` | 2x3, 4, 4.3 | 26 | ● |  |
| `IfcAxis2Placement2D` | 2x3, 4, 4.3 | 24 | ● |  |
| `IfcRectangleProfileDef` | 2x3, 4, 4.3 | 22 |  |  |
| `IfcClosedShell` | 2x3, 4, 4.3 | 21 | ● |  |
| `IfcArbitraryClosedProfileDef` | 2x3, 4, 4.3 | 19 | ● |  |
| `IfcFaceBound` | 2x3, 4, 4.3 | 19 |  |  |
| `IfcFace` | 2x3, 4, 4.3 | 17 |  |  |
| `IfcPolyLoop` | 2x3, 4, 4.3 | 17 |  |  |
| `IfcVertexPoint` | 2x3, 4, 4.3 | 16 |  | In an advanced B-rep. |
| `IfcAdvancedFace` | 4, 4.3 | 15 |  | In an advanced B-rep. |
| `IfcEdgeCurve` | 2x3, 4, 4.3 | 15 |  | In an advanced B-rep. |
| `IfcEdgeLoop` | 2x3, 4, 4.3 | 15 |  | In an advanced B-rep. |
| `IfcOrientedEdge` | 2x3, 4, 4.3 | 15 |  | In an advanced B-rep. |
| `IfcCircle` | 2x3, 4, 4.3 | 13 |  |  |
| `IfcIndexedPolyCurve` | 4, 4.3 | 13 | ● | Lines and three-point arcs, exactly. |
| `IfcIndexedPolygonalFace` | 4, 4.3 | 13 | ● |  |
| `IfcPlane` | 2x3, 4, 4.3 | 12 |  | Bounding a half-space; as a face surface it is refused with its B-rep. |
| `IfcTrimmedCurve` | 2x3, 4, 4.3 | 12 |  | Of a circle, a line, an ellipse or a B-spline or Bézier curve; a trim that runs past the end of an open curve is refused. |
| `IfcConnectedFaceSet` | 2x3, 4, 4.3 | 11 |  |  |
| `IfcCircleProfileDef` | 2x3, 4, 4.3 | 10 |  |  |
| `IfcOpenShell` | 2x3, 4, 4.3 | 10 |  |  |
| `IfcCompositeCurve` | 2x3, 4, 4.3 | 9 | ● |  |
| `IfcBSplineCurveWithKnots` | 4, 4.3 | 8 |  | In an advanced B-rep, and in a profile, any degree, clamped or not (each span its Bézier, by de Boor's algorithm run as a blossom). Refused in a revolved profile and as a grid axis. |
| `IfcIShapeProfileDef` | 2x3, 4, 4.3 | 8 |  | With its fillets and sloped flanges. The standard does not fix where a sloped flange's thickness is measured; it is read as IfcOpenShell reads it, at the flange tips. |
| `IfcRationalBSplineCurveWithKnots` | 4, 4.3 | 8 |  | As IfcBSplineCurveWithKnots. |
| `IfcRationalBSplineSurfaceWithKnots` | 4, 4.3 | 8 |  | In an advanced B-rep. |
| `IfcSurfaceCurve` | 4, 4.3 | 8 |  | Its 3D curve, in an advanced B-rep, whichever representation is its master. |
| `IfcArbitraryOpenProfileDef` | 2x3, 4, 4.3 | 7 |  | The section of a sectioned surface; elsewhere an open profile bounds no area and is not read. |
| `IfcArbitraryProfileDefWithVoids` | 2x3, 4, 4.3 | 7 | ● |  |
| `IfcBSplineSurfaceWithKnots` | 4, 4.3 | 7 |  | In an advanced B-rep. |
| `IfcCompositeCurveSegment` | 2x3, 4, 4.3 | 7 |  |  |
| `IfcIntersectionCurve` | 4, 4.3 | 7 |  | As IfcSurfaceCurve. |
| `IfcPcurve` | 4, 4.3 | 6 |  | An edge's curve on a face's surface, in an advanced B-rep. |
| `IfcCartesianPointList2D` | 4, 4.3 | 5 | ● |  |
| `IfcCartesianTransformationOperator3DnonUniform` | 2x3, 4, 4.3 | 3 | ● |  |
| `IfcCircleHollowProfileDef` | 2x3, 4, 4.3 | 3 |  |  |
| `IfcIndexedPolygonalFaceWithVoids` | 4, 4.3 | 3 | ● |  |
| `IfcAxis1Placement` | 2x3, 4, 4.3 | 2 | ● |  |
| `IfcCartesianTransformationOperator2D` | 2x3, 4, 4.3 | 2 | ● |  |
| `IfcCurveSegment` | 4.3 | 2 |  | Read for linear placements, sectioned solids and alignment axes: a piece of any of the parent curves below, by length or by parameter value. |
| `IfcCylindricalSurface` | 4, 4.3 | 2 |  | In an advanced B-rep. |
| `IfcDerivedProfileDef` | 2x3, 4, 4.3 | 2 |  | Moved, turned and scaled alike in both directions. |
| `IfcEllipse` | 2x3, 4, 4.3 | 2 |  | In an advanced B-rep, and in a profile (as rational quadratic spans). Refused in a revolved profile and as a grid axis. |
| `IfcGradientCurve` | 4.3 | 2 | ● | Read for linear placements, sectioned solids and alignment axes: its height and grade over its base curve's length, the profile's distance at a length found by Newton–Raphson iteration. |
| `IfcLine` | 2x3, 4, 4.3 | 2 |  | Trimmed by points. |
| `IfcPointByDistanceExpression` | 4.3 | 2 |  | Read for a linear placement: a distance along as a length, offsets across, up and along. |
| `IfcRectangleHollowProfileDef` | 2x3, 4, 4.3 | 2 |  |  |
| `IfcVector` | 2x3, 4, 4.3 | 2 | ● |  |
| `IfcRoundedRectangleProfileDef` | 2x3, 4, 4.3 | 1 |  |  |
| `IfcTShapeProfileDef` | 2x3, 4, 4.3 | 1 |  | With its fillets, sloped flange and sloped web. The standard does not fix where a sloped thickness is measured; the flange is read halfway out along each side and the web at mid-depth, the places IfcOpenShell measures them. |
| `Ifc2DCompositeCurve` | 2x3 |  |  |  |
| `IfcAsymmetricIShapeProfileDef` | 2x3, 4, 4.3 |  |  | Its two flanges, fillets and toes as arcs; a sloped flange read as an I section's. |
| `IfcBezierCurve` | 2x3 |  |  | In a profile, as IfcBSplineCurveWithKnots. |
| `IfcCartesianTransformationOperator2DnonUniform` | 2x3, 4, 4.3 |  | ● | Its arcs become ellipses' arcs, exactly. |
| `IfcCenterLineProfileDef` | 2x3, 4, 4.3 |  |  | Its center line of lines and arcs offset half the thickness to each side, exactly, its ends square; a closed one a ring. The standard does not say how a corner joins: two straight pieces are mitered, and a corner beside an arc is refused. IfcOpenShell reads the center line as a closed outline and ignores the thickness. |
| `IfcClothoid` | 4.3 |  |  | A parent curve of a curve segment: its Fresnel integrals by Gauss–Legendre quadrature, to the precision of a double. |
| `IfcCompositeCurveOnSurface` | 4, 4.3 |  |  |  |
| `IfcCompositeProfileDef` | 2x3, 4, 4.3 |  | ● | Each profile a solid of its own; profiles that overlap are refused. |
| `IfcCosineSpiral` | 4.3 |  |  | As IfcClothoid. |
| `IfcCShapeProfileDef` | 2x3, 4, 4.3 |  |  | With its fillets. |
| `IfcEllipseProfileDef` | 2x3, 4, 4.3 |  |  | As rational quadratic spans, exactly. |
| `IfcFaceSurface` | 2x3, 4, 4.3 |  |  | In an advanced B-rep. |
| `IfcLShapeProfileDef` | 2x3, 4, 4.3 |  |  | With its fillets and sloped legs. The standard does not fix where a sloped leg's thickness is measured; it is read as IfcOpenShell reads it, on the profile's axes. |
| `IfcMirroredProfileDef` | 4, 4.3 |  |  |  |
| `IfcOffsetCurve2D` | 2x3, 4, 4.3 |  |  | A basis of lines and circle arcs offset exactly: each line moved, each arc made concentric, to the left where the distance is positive. A basis with a corner is refused (the standard asks for a tangent at every point), as is one that bends tighter than the offset, and a basis curved other than as a circle. |
| `IfcOpenCrossProfileDef` | 4.3 |  |  | The section of a sectioned surface: widths and slopes from its offset point. |
| `IfcPolynomialCurve` | 4.3 |  |  | A parent curve of a curve segment: its length by Gauss–Legendre quadrature, a length's parameter by Newton–Raphson iteration. |
| `IfcRationalBezierCurve` | 2x3 |  |  | In a profile, as IfcBSplineCurveWithKnots. |
| `IfcReparametrisedCompositeCurveSegment` | 4, 4.3 |  |  | As IfcCompositeCurveSegment: its parameter length changes no point of the curve. |
| `IfcSeamCurve` | 4, 4.3 |  |  | As IfcSurfaceCurve. |
| `IfcSecondOrderPolynomialSpiral` | 4.3 |  |  | As IfcClothoid. |
| `IfcSegmentedReferenceCurve` | 4.3 |  |  | A cant over a gradient curve: its elevation and roll, as IfcOpenShell reads them. |
| `IfcSeventhOrderPolynomialSpiral` | 4.3 |  |  | As IfcClothoid. |
| `IfcSineSpiral` | 4.3 |  |  | As IfcClothoid. |
| `IfcSphericalSurface` | 4, 4.3 |  |  | In an advanced B-rep. |
| `IfcThirdOrderPolynomialSpiral` | 4.3 |  |  | As IfcClothoid. |
| `IfcToroidalSurface` | 4, 4.3 |  |  | In an advanced B-rep. |
| `IfcTrapeziumProfileDef` | 2x3, 4, 4.3 |  |  |  |
| `IfcUShapeProfileDef` | 2x3, 4, 4.3 |  |  | With its fillets and sloped flanges, the thickness measured on the y axis as the standard's figure shows. |
| `IfcVertexLoop` | 2x3, 4, 4.3 |  |  | In an advanced B-rep. |
| `IfcZShapeProfileDef` | 2x3, 4, 4.3 |  |  | With its fillets. |

## Not read yet

Refused by name with a reason and counted in the result, never approximated. An element whose body is refused is still listed, with no body.

| Entity | Schemas | Corpus files | RV 4.3 | Note |
|---|---|---:|:---:|---|
| `IfcSurfaceOfLinearExtrusion` | 2x3, 4, 4.3 | 7 |  |  |
| `IfcCurveBoundedPlane` | 2x3, 4, 4.3 | 4 |  |  |
| `IfcEdge` | 2x3, 4, 4.3 | 1 |  |  |
| `IfcBoundaryCurve` | 4, 4.3 |  |  |  |
| `IfcBoundedSurface` | 2x3 |  |  |  |
| `IfcCraneRailAShapeProfileDef` | 2x3 |  |  |  |
| `IfcCraneRailFShapeProfileDef` | 2x3 |  |  |  |
| `IfcCurveBoundedSurface` | 4, 4.3 |  |  |  |
| `IfcLoop` | 2x3, 4, 4.3 |  |  |  |
| `IfcOffsetCurve3D` | 2x3, 4, 4.3 |  |  |  |
| `IfcOuterBoundaryCurve` | 4, 4.3 |  |  |  |
| `IfcPath` | 2x3, 4, 4.3 |  |  |  |
| `IfcPointOnCurve` | 2x3, 4, 4.3 |  |  |  |
| `IfcPointOnSurface` | 2x3, 4, 4.3 |  |  |  |
| `IfcRectangularTrimmedSurface` | 2x3, 4, 4.3 |  |  |  |
| `IfcRevolvedAreaSolidTapered` | 4, 4.3 |  |  |  |
| `IfcSectionedSpine` | 2x3, 4, 4.3 |  |  |  |
| `IfcSubedge` | 2x3, 4, 4.3 |  |  |  |
| `IfcSurfaceOfRevolution` | 2x3, 4, 4.3 |  |  |  |
| `IfcVertex` | 2x3, 4, 4.3 |  |  |  |

## Not body geometry

Annotation, presentation, other representations and alignment geometry. The reader builds bodies only.

| Entity | Schemas | Corpus files | RV 4.3 | Note |
|---|---|---:|:---:|---|
| `IfcStyledItem` | 2x3, 4, 4.3 | 36 | ● | Colors and styles: for the application, from the source document. |
| `IfcBoundingBox` | 2x3, 4, 4.3 | 29 | ● | A Box representation, not a body. |
| `IfcFillAreaStyleHatching` | 2x3, 4, 4.3 | 4 | ● |  |
| `IfcAngularDimension` | 2x3 |  |  |  |
| `IfcAnnotationCurveOccurrence` | 2x3 |  |  |  |
| `IfcAnnotationFillArea` | 2x3, 4, 4.3 |  | ● |  |
| `IfcAnnotationFillAreaOccurrence` | 2x3 |  |  |  |
| `IfcAnnotationSurface` | 2x3 |  |  |  |
| `IfcAnnotationSurfaceOccurrence` | 2x3 |  |  |  |
| `IfcAnnotationSymbolOccurrence` | 2x3 |  |  |  |
| `IfcAnnotationTextOccurrence` | 2x3 |  |  |  |
| `IfcDefinedSymbol` | 2x3 |  |  |  |
| `IfcDiameterDimension` | 2x3 |  |  |  |
| `IfcDimensionCurve` | 2x3 |  |  |  |
| `IfcDimensionCurveDirectedCallout` | 2x3 |  |  |  |
| `IfcDimensionCurveTerminator` | 2x3 |  |  |  |
| `IfcDraughtingCallout` | 2x3 |  |  |  |
| `IfcFillAreaStyleTiles` | 2x3, 4, 4.3 |  |  |  |
| `IfcFillAreaStyleTileSymbolWithStyle` | 2x3 |  |  |  |
| `IfcLightSourceAmbient` | 2x3, 4, 4.3 |  |  |  |
| `IfcLightSourceDirectional` | 2x3, 4, 4.3 |  |  |  |
| `IfcLightSourceGoniometric` | 2x3, 4, 4.3 |  |  |  |
| `IfcLightSourcePositional` | 2x3, 4, 4.3 |  |  |  |
| `IfcLightSourceSpot` | 2x3, 4, 4.3 |  |  |  |
| `IfcLinearDimension` | 2x3 |  |  |  |
| `IfcOffsetCurveByDistances` | 4.3 |  |  |  |
| `IfcOneDirectionRepeatFactor` | 2x3 |  |  |  |
| `IfcPlanarBox` | 2x3, 4, 4.3 |  |  |  |
| `IfcPlanarExtent` | 2x3, 4, 4.3 |  |  |  |
| `IfcProjectionCurve` | 2x3 |  |  |  |
| `IfcRadiusDimension` | 2x3 |  |  |  |
| `IfcStructuredDimensionCallout` | 2x3 |  |  |  |
| `IfcTerminatorSymbol` | 2x3 |  |  |  |
| `IfcTextLiteral` | 2x3, 4, 4.3 |  | ● |  |
| `IfcTextLiteralWithExtent` | 2x3, 4, 4.3 |  |  |  |
| `IfcTwoDirectionRepeatFactor` | 2x3 |  |  |  |
