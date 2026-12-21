/**
 * What the reader does with each IFC geometry entity: every concrete
 * entity under `IfcRepresentationItem` and `IfcProfileDef` in IFC2X3,
 * IFC4 and IFC4X3_ADD2 (the list in
 * `test-models/corpus/ifc/standards/geometry-entities.json`). The table
 * is checked against that list and against the reader's own code
 * (`ifcCoverage.test.ts`), and written out as `packages/kernel-ifc/COVERAGE.md`.
 * @internal
 */

/**
 * How the reader takes an entity.
 * @internal
 */
export type IfcCoverageStatus =
    /** A body item read exactly: flat faces flat, arcs as arcs. */
    | 'exact'
    /** A body item read as the flat faces the file gives. */
    | 'faces'
    /** Read where it appears inside an item the reader reads (a profile's curve, a shell's face, a placement). */
    | 'within'
    /** Geometry for a body that is not read yet: refused by name and counted, never approximated. */
    | 'refused'
    /** Not geometry for a body: annotation, presentation, a bounding box, alignment curves, or a part of an item that is refused. */
    | 'other';

/**
 * One entity: its status, and a note where the status needs one.
 * @internal
 */
export type IfcCoverageEntry = readonly [IfcCoverageStatus, string?];

/**
 * The table, by entity name.
 * @internal
 */
export const IFC_COVERAGE: Readonly<Record<string, IfcCoverageEntry>> = {
    // Solids and other body items.
    IfcExtrudedAreaSolid: ['exact', 'Any profile below; slanted extrusions too. A side on an ellipse, a B-spline or a Bézier curve is the ruled NURBS face over its rational Bézier spans; arcs under an uneven scale are ellipses\' arcs, held so.'],
    IfcRevolvedAreaSolid: ['exact', 'Straight pieces clear of the axis as cylinders, cones and flat rings; a profile with an arc (a torus), or one reaching its axis, turned by the kernel\'s revolve, its holes cut by the exact Boolean.'],
    IfcBooleanResult: ['exact', 'Difference only; the cut is made by the kernel\'s Boolean after the build.'],
    IfcBooleanClippingResult: ['exact', 'As IfcBooleanResult.'],
    IfcHalfSpaceSolid: ['exact', 'As the second operand of a difference.'],
    IfcPolygonalBoundedHalfSpace: ['exact', 'As the second operand of a difference, bounded by a polyline.'],
    IfcSweptDiskSolid: ['exact', 'A circle or a ring swept along lines and arcs by the kernel\'s path sweep; bends are exact tori. A sharp corner is mitered (the two bars cut back to the plane that halves it and joined); a closed directrix is swept as two halves joined, a whole circle turned into a torus. A bend tighter than the disk, or StartParam and EndParam short of the whole curve, are refused.'],
    IfcSweptDiskSolidPolygonal: ['exact', 'Its corners rounded by the fillet radius, then as IfcSweptDiskSolid.'],
    IfcExtrudedAreaSolidTapered: ['exact', 'Its end profile the start one scaled about a point: flat sides, an arc\'s side the ruled face between two parallel arcs, and a spline\'s the ruled NURBS face between its two spans.'],
    IfcMappedItem: ['exact', 'Mapped at its transformation, uneven scales included.'],
    IfcCsgSolid: ['exact', 'Its tree: one primitive, or a Boolean difference of them.'],
    IfcBlock: ['exact', 'Flat faces, from the corner at its position.'],
    IfcRectangularPyramid: ['exact', 'Flat faces, the apex above the middle of the base.'],
    IfcRightCircularCylinder: ['exact', 'A circle extruded: an exact cylinder.'],
    IfcRightCircularCone: ['exact', 'Its meridian turned by the kernel\'s revolve: an exact cone. Refused under an uneven scale.'],
    IfcGeometricSet: ['exact', 'As a body: its curves as detached wires (lines and arcs, a closed flat curve left unfilled) and its points as point marks, each tagged with its entity. Surfaces in it are refused.'],
    IfcGeometricCurveSet: ['exact', 'As IfcGeometricSet.'],
    IfcSphere: ['exact', 'Its meridian turned by the kernel\'s revolve: an exact sphere. Refused under an uneven scale.'],
    IfcFacetedBrep: ['faces'],
    IfcFaceBasedSurfaceModel: ['faces'],
    IfcShellBasedSurfaceModel: ['faces'],
    IfcTriangulatedFaceSet: ['faces'],
    IfcTriangulatedIrregularNetwork: ['faces', 'Triangles the file flags as holes or voids left out; breaklines kept as edges, even between flat neighbors.'],
    IfcPolygonalFaceSet: ['faces'],
    IfcFacetedBrepWithVoids: ['faces', 'Each void\'s solid cut from the outer one by the exact Boolean.'],
    IfcBoxedHalfSpace: ['exact', 'As the second operand of a difference, as its half-space: the enclosure only bounds where it is evaluated.'],
    IfcRevolvedAreaSolidTapered: ['refused'],
    IfcSurfaceCurveSweptAreaSolid: ['exact', 'The profile swept where it stands by the kernel\'s path sweep along lines and arcs, its x the plane\'s normal (as IfcOpenShell reads it); a closed directrix as two halves joined, holes swept and cut out. Refused on a reference surface other than a plane, a directrix off it, a profile curved other than as a circle\'s arc, or StartParam and EndParam short of the whole curve. Along an alignment curve (a gradient or segmented reference curve, or curve segments), each profile corner runs along an edge fitted as cubic pieces within the file\'s precision (counted, and said in the ledger), the faces between them ruled, from StartParam to EndParam as distances along; where the directrix turns at a joint (a grade change with no vertical curve), one solid either side, each ending square to its own tangent. Profiles with curved pieces are refused there.'],
    IfcFixedReferenceSweptAreaSolid: ['exact', 'The profile swept where it stands by the kernel\'s path sweep along lines and arcs, its x the fixed reference made square to the directrix; a closed directrix as two halves joined, holes swept and cut out. Refused where carrying the profile without rolling would turn it away from the fixed reference, on a profile curved other than as a circle\'s arc, or StartParam and EndParam short of the whole curve. Along an alignment curve (a gradient or segmented reference curve, or curve segments), each profile corner runs along an edge fitted as cubic pieces within the file\'s precision (counted, and said in the ledger), the faces between them ruled, from StartParam to EndParam as distances along; where the directrix turns at a joint (a grade change with no vertical curve), one solid either side, each ending square to its own tangent. Profiles with curved pieces are refused there.'],
    IfcDirectrixDerivedReferenceSweptAreaSolid: ['exact', 'As IfcFixedReferenceSweptAreaSolid: along lines and arcs the directrix carries no tangent plane, so nothing is added to the fixed reference. Along a segmented reference curve the profile also turns about the tangent as far as the cant has rolled since the directrix\'s start, as IFC 4.3 defines it (IfcOpenShell 0.9 takes the directrix\'s own left as the profile\'s x instead).'],
    IfcSectionedSolidHorizontal: ['exact', 'Sections along a directrix (an alignment curve, or lines and arcs), standing upright, interpolated linearly between them as IfcOpenShell builds them. Each section corner runs along an edge fitted as cubic pieces within the file\'s precision (counted, and said in the ledger); between two edges the face is ruled, as the file\'s straight section pieces make it. Where the directrix turns at a joint, one solid either side. Sections with curved pieces are refused.'],
    IfcSectionedSpine: ['refused'],
    IfcSectionedSurface: ['exact', 'As IfcSectionedSolidHorizontal, with open sections: an open shell.'],
    IfcAdvancedBrep: ['exact', 'By the STEP reader\'s B-rep code: faces on planes, cylinders, spheres, tori and B-spline surfaces. An edge whose pcurve is its master is read by its 3D curve, checked on its faces. Refused mirrored or under an uneven scale.'],
    IfcAdvancedBrepWithVoids: ['exact', 'As IfcAdvancedBrep, its voids inner shells.'],

    // Profiles.
    IfcRectangleProfileDef: ['within'],
    IfcRoundedRectangleProfileDef: ['within'],
    IfcRectangleHollowProfileDef: ['within'],
    IfcCircleProfileDef: ['within'],
    IfcCircleHollowProfileDef: ['within'],
    IfcIShapeProfileDef: ['within', 'With its fillets and sloped flanges. The standard does not fix where a sloped flange\'s thickness is measured; it is read as IfcOpenShell reads it, at the flange tips.'],
    IfcLShapeProfileDef: ['within', 'With its fillets and sloped legs. The standard does not fix where a sloped leg\'s thickness is measured; it is read as IfcOpenShell reads it, on the profile\'s axes.'],
    IfcTShapeProfileDef: ['within', 'With its fillets, sloped flange and sloped web. The standard does not fix where a sloped thickness is measured; the flange is read halfway out along each side and the web at mid-depth, the places IfcOpenShell measures them.'],
    IfcUShapeProfileDef: ['within', 'With its fillets and sloped flanges, the thickness measured on the y axis as the standard\'s figure shows.'],
    IfcCShapeProfileDef: ['within', 'With its fillets.'],
    IfcZShapeProfileDef: ['within', 'With its fillets.'],
    IfcTrapeziumProfileDef: ['within'],
    IfcArbitraryClosedProfileDef: ['within'],
    IfcArbitraryProfileDefWithVoids: ['within'],
    IfcDerivedProfileDef: ['within', 'Moved, turned and scaled alike in both directions.'],
    IfcMirroredProfileDef: ['within'],
    IfcCompositeProfileDef: ['within', 'Each profile a solid of its own; profiles that overlap are refused.'],
    IfcAsymmetricIShapeProfileDef: ['within', 'Its two flanges, fillets and toes as arcs; a sloped flange read as an I section\'s.'],
    IfcEllipseProfileDef: ['within', 'As rational quadratic spans, exactly.'],
    IfcCraneRailAShapeProfileDef: ['refused'],
    IfcCraneRailFShapeProfileDef: ['refused'],
    IfcArbitraryOpenProfileDef: ['within', 'The section of a sectioned surface; elsewhere an open profile bounds no area and is not read.'],
    IfcCenterLineProfileDef: ['within', 'Its center line of lines and arcs offset half the thickness to each side, exactly, its ends square; a closed one a ring. The standard does not say how a corner joins: two straight pieces are mitered, and a corner beside an arc is refused. IfcOpenShell reads the center line as a closed outline and ignores the thickness.'],
    IfcOpenCrossProfileDef: ['within', 'The section of a sectioned surface: widths and slopes from its offset point.'],

    // Curves, points and placements, read inside profiles and placements.
    IfcPolyline: ['within'],
    IfcIndexedPolyCurve: ['within', 'Lines and three-point arcs, exactly.'],
    IfcCompositeCurve: ['within'],
    Ifc2DCompositeCurve: ['within'],
    IfcCompositeCurveOnSurface: ['within'],
    IfcCompositeCurveSegment: ['within'],
    IfcTrimmedCurve: ['within', 'Of a circle, a line, an ellipse or a B-spline or Bézier curve; a trim that runs past the end of an open curve is refused.'],
    IfcCircle: ['within'],
    IfcLine: ['within', 'Trimmed by points.'],
    IfcVector: ['within'],
    IfcCartesianPoint: ['within'],
    IfcCartesianPointList2D: ['within'],
    IfcCartesianPointList3D: ['within'],
    IfcDirection: ['within'],
    IfcAxis1Placement: ['within'],
    IfcAxis2Placement2D: ['within'],
    IfcAxis2Placement3D: ['within'],
    IfcCartesianTransformationOperator2D: ['within'],
    IfcCartesianTransformationOperator3D: ['within'],
    IfcCartesianTransformationOperator3DnonUniform: ['within'],
    IfcCartesianTransformationOperator2DnonUniform: ['within', 'Its arcs become ellipses\' arcs, exactly.'],
    IfcEllipse: ['within', 'In an advanced B-rep, and in a profile (as rational quadratic spans). Refused in a revolved profile and as a grid axis.'],
    IfcBSplineCurveWithKnots: ['within', 'In an advanced B-rep, and in a profile, any degree, clamped or not (each span its Bézier, by de Boor\'s algorithm run as a blossom). Refused in a revolved profile and as a grid axis.'],
    IfcRationalBSplineCurveWithKnots: ['within', 'As IfcBSplineCurveWithKnots.'],
    IfcBezierCurve: ['within', 'In a profile, as IfcBSplineCurveWithKnots.'],
    IfcRationalBezierCurve: ['within', 'In a profile, as IfcBSplineCurveWithKnots.'],
    IfcOffsetCurve2D: ['within', 'A basis of lines and circle arcs offset exactly: each line moved, each arc made concentric, to the left where the distance is positive. A basis with a corner is refused (the standard asks for a tangent at every point), as is one that bends tighter than the offset, and a basis curved other than as a circle.'],
    IfcOffsetCurve3D: ['refused'],
    IfcReparametrisedCompositeCurveSegment: ['within', 'As IfcCompositeCurveSegment: its parameter length changes no point of the curve.'],

    // Topology of faceted solids and surface models.
    IfcClosedShell: ['within'],
    IfcOpenShell: ['within'],
    IfcConnectedFaceSet: ['within'],
    IfcFace: ['within'],
    IfcFaceBound: ['within'],
    IfcFaceOuterBound: ['within'],
    IfcPolyLoop: ['within'],
    IfcIndexedPolygonalFace: ['within'],
    IfcIndexedPolygonalFaceWithVoids: ['within'],

    // Parts of advanced B-reps and surfaces, refused with them.
    IfcAdvancedFace: ['within', 'In an advanced B-rep.'],
    IfcFaceSurface: ['within', 'In an advanced B-rep.'],
    IfcEdgeLoop: ['within', 'In an advanced B-rep.'],
    IfcOrientedEdge: ['within', 'In an advanced B-rep.'],
    IfcEdgeCurve: ['within', 'In an advanced B-rep.'],
    IfcEdge: ['refused'],
    IfcSubedge: ['refused'],
    IfcVertexPoint: ['within', 'In an advanced B-rep.'],
    IfcVertex: ['refused'],
    IfcVertexLoop: ['within', 'In an advanced B-rep.'],
    IfcLoop: ['refused'],
    IfcPath: ['refused'],
    IfcPlane: ['within', 'Bounding a half-space; as a face surface it is refused with its B-rep.'],
    IfcCylindricalSurface: ['within', 'In an advanced B-rep.'],
    IfcSphericalSurface: ['within', 'In an advanced B-rep.'],
    IfcToroidalSurface: ['within', 'In an advanced B-rep.'],
    IfcBSplineSurfaceWithKnots: ['within', 'In an advanced B-rep.'],
    IfcRationalBSplineSurfaceWithKnots: ['within', 'In an advanced B-rep.'],
    IfcSurfaceOfLinearExtrusion: ['refused'],
    IfcSurfaceOfRevolution: ['refused'],
    IfcCurveBoundedPlane: ['refused'],
    IfcCurveBoundedSurface: ['refused'],
    IfcRectangularTrimmedSurface: ['refused'],
    IfcBoundedSurface: ['refused'],
    IfcSurfaceCurve: ['within', 'Its 3D curve, in an advanced B-rep, whichever representation is its master.'],
    IfcIntersectionCurve: ['within', 'As IfcSurfaceCurve.'],
    IfcSeamCurve: ['within', 'As IfcSurfaceCurve.'],
    IfcPcurve: ['within', 'An edge\'s curve on a face\'s surface, in an advanced B-rep.'],
    IfcBoundaryCurve: ['refused'],
    IfcOuterBoundaryCurve: ['refused'],
    IfcPointOnCurve: ['refused'],
    IfcPointOnSurface: ['refused'],

    // Alignment geometry (IFC 4.3): curves and placements along a road or rail, read for linear placements, sectioned solids and alignment axes (an alignment's axis is read as a wire).
    IfcGradientCurve: ['within', 'Read for linear placements, sectioned solids and alignment axes: its height and grade over its base curve\'s length, the profile\'s distance at a length found by Newton–Raphson iteration.'],
    IfcSegmentedReferenceCurve: ['within', 'A cant over a gradient curve: its elevation and roll, as IfcOpenShell reads them.'],
    IfcCurveSegment: ['within', 'Read for linear placements, sectioned solids and alignment axes: a piece of any of the parent curves below, by length or by parameter value.'],
    IfcClothoid: ['within', 'A parent curve of a curve segment: its Fresnel integrals by Gauss–Legendre quadrature, to the precision of a double.'],
    IfcCosineSpiral: ['within', 'As IfcClothoid.'],
    IfcSineSpiral: ['within', 'As IfcClothoid.'],
    IfcSecondOrderPolynomialSpiral: ['within', 'As IfcClothoid.'],
    IfcThirdOrderPolynomialSpiral: ['within', 'As IfcClothoid.'],
    IfcSeventhOrderPolynomialSpiral: ['within', 'As IfcClothoid.'],
    IfcPolynomialCurve: ['within', 'A parent curve of a curve segment: its length by Gauss–Legendre quadrature, a length\'s parameter by Newton–Raphson iteration.'],
    IfcOffsetCurveByDistances: ['other'],
    IfcPointByDistanceExpression: ['within', 'Read for a linear placement: a distance along as a length, offsets across, up and along.'],
    IfcAxis2PlacementLinear: ['exact', 'An element placed along an alignment: x along the curve\'s tangent, z square to it in the upright plane through it, Axis and RefDirection turned in that frame. Refused on a distance given as a parameter value, or the pre-release (IFC 4.3 RC) form.'],

    // Not bodies: other representations, presentation and annotation.
    IfcBoundingBox: ['other', 'A Box representation, not a body.'],
    IfcStyledItem: ['other', 'Colors and styles: for the application, from the source document.'],
    IfcTextLiteral: ['other'],
    IfcTextLiteralWithExtent: ['other'],
    IfcAnnotationFillArea: ['other'],
    IfcAnnotationSurface: ['other'],
    IfcFillAreaStyleHatching: ['other'],
    IfcFillAreaStyleTiles: ['other'],
    IfcFillAreaStyleTileSymbolWithStyle: ['other'],
    IfcOneDirectionRepeatFactor: ['other'],
    IfcTwoDirectionRepeatFactor: ['other'],
    IfcPlanarExtent: ['other'],
    IfcPlanarBox: ['other'],
    IfcDefinedSymbol: ['other'],
    IfcLightSourceAmbient: ['other'],
    IfcLightSourceDirectional: ['other'],
    IfcLightSourceGoniometric: ['other'],
    IfcLightSourcePositional: ['other'],
    IfcLightSourceSpot: ['other'],
    IfcAnnotationCurveOccurrence: ['other'],
    IfcAnnotationFillAreaOccurrence: ['other'],
    IfcAnnotationSurfaceOccurrence: ['other'],
    IfcAnnotationSymbolOccurrence: ['other'],
    IfcAnnotationTextOccurrence: ['other'],
    IfcDimensionCurve: ['other'],
    IfcProjectionCurve: ['other'],
    IfcTerminatorSymbol: ['other'],
    IfcDimensionCurveTerminator: ['other'],
    IfcDraughtingCallout: ['other'],
    IfcDimensionCurveDirectedCallout: ['other'],
    IfcStructuredDimensionCallout: ['other'],
    IfcAngularDimension: ['other'],
    IfcDiameterDimension: ['other'],
    IfcLinearDimension: ['other'],
    IfcRadiusDimension: ['other'],
};
