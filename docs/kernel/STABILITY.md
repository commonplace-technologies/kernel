---
title: "Stable and experimental names"
---

# Stable and experimental names

From 0.3.0 the kernel has a first set of stable names. A host can build on
them with the promise below. Every other name the package exports is
experimental and may change in any release.

## What “stable” promises

For a name marked stable:

1. **Its spelling and its meaning stay.** No rename and no removal in any 0.x or 1.x release without a deprecation first. A deprecated name keeps working for at least two minor releases; the editor strikes it through and names the replacement, and the release notes say so.
2. **A call that worked keeps working.** The same arguments give the same kind of answer. Two exceptions, both in the user’s favor: a wrong answer becomes the right one or a refusal, and a refusal may become an answer.
3. **It may grow, never shrink.** New optional operands, new adverbs, new modes, new value fields, new refusal codes and new members of a list of words may be added in a minor release. A host should treat an unknown code by its `kind` and give every `switch` a default.
4. **A refusal code is a name too.** A stable verb’s codes are never renamed or removed.
5. **A file saved stays readable.** A model saved by any stable release loads in every later one.
6. **What is not promised:** the sentence in `error.message` (show it, never test it), speed, the exact strings of new ids, anything marked experimental, and the internal entry for the kernel’s own packages.

## The stable names

| Part of speech | Names |
|---|---|
| The noun you hold | `Model`, `loadKernel`, `KernelOptions` |
| Proper nouns | `BodyId`, `FaceId`, `EdgeId`, `VertexId` |
| Shapes a call takes | `Point3`, `Vector3Like`, `Matrix4Like`, `LengthUnit` |
| The reply | `VerbResult`, `VerbError`, `VerbNotice`, `VerbEntityIds`, `Refusal`, `RefusalCode`, `RefusalKind`, `refusalKind`, `refusalCodes`, `canRun`, `CanRunOperands`, `CanRunResult`, `KernelVerbName` |
| Drawing verbs | `draw.line`, `draw.rectangle`, `draw.points`, `draw.circle`, `draw.ellipse`, `draw.arc`, `draw.curve`, `draw.cuboid` |
| Shaping verbs | `offset`, `loft`, `revolve`, `sweep`, `skin`, `develop` |
| Combining and cleaning verbs | `unite`, `subtract`, `intersect`, `imprint`, `merge`, `erase` |
| History | `undo`, `redo` |
| Keeping | `saveModel`, `loadModel`, `ModelDocument`, `LoadOptions`, `LoadRefusal`, `MODEL_DOCUMENT_FORMAT`, `MODEL_FORMAT_VERSION` |
| Reading | `query` and `KernelQuery`, with `BodyRecord`, `FaceRecord`, `EdgeRecord`, `VertexRecord`, `EntityKind`, `BodyPointClass`, `FacePointClass`, `FaceProjection`, `FaceHit`, `EdgeHit`, `TangentPlane`, `EdgeCrossing`, `EdgeIntersection`, `MassPropertiesOptions`, `MassPropertiesRecord`, `MassPropertiesResult`, `PrincipalMoments`, `Tensor3`; `validate` and `ValidationProblem`; `tessellate`, `KernelTessellation`, `TessellationOptions`, `FaceTriangles`, `FaceAttributes`, `EdgePolyline` |

Each verb comes with its operand and value types: `DrawLineParams`, `DrawLineValue`, `DrawRectangleParams`, `DrawPointsParams`, `DrawPointsValue`, `DrawCircleParams`, `DrawCircleValue`, `DrawEllipseParams`, `DrawEllipseValue`, `DrawArcParams`, `DrawArcValue`, `DrawCurveParams`, `DrawCurveValue`, `DrawCuboidParams`, `CuboidRectangleBase`, `CuboidSectorBase`, `OffsetParams`, `OffsetValue`, `LoftParams`, `RevolveParams`, `RevolveProfile`, `SweepParams`, `SkinParams`, `SkinValue`, `DevelopParams`, `DevelopRailParams`, `DevelopTangentParams`, `DevelopValue`, `CombineParams`, `CombineValue`, `ImprintParams`, `ImprintValue`, `MergeParams`, `MergeValue`, `EraseParams` and `EraseValue`. Its refusal codes are the ones [Refusals and `canRun`](REFUSALS.md) lists.

`IGeometryKernel` is stable too, and deprecated: it goes at 1.0.

## The Booleans

For `unite`, `subtract` and `intersect`, a call with `other` alone acts on the whole model.

## Experimental parts of stable names

A stable name can carry a part that is not promised yet. Its documentation
marks that part `@experimental`:

- a verb result’s `became`;
- the `query` reads `edgeIdOf`, `vertexRing`, `faceDomain`, `edgeCurve`, `faceSurface`, `intersectEdgeFace`, `develop` and `unfold`;
- a face record’s `surface` and `source`, and an edge record’s `curve`;
- a saved document’s `tolerances`, `since` and `merged`, and `LoadOptions.tolerances`;
- the `history` option of `Model`, `Model.clone` and `loadModel`.

`draw.arcTwoPoint` and `draw.arcCenterRadius` are deprecated and go in
0.5.0: `draw.arc` takes both of their shapes.

## In the code

Each stable name is tagged `@public` and `@stability stable` where it is
declared (ADR-306), and `packages/kernel/src/api/kernel.ts` exports it.
`scripts/kernel/api-surface.json` records every name with its tier, so a
change shows in review, and `npm run check:api` fails when the two
disagree. The shipped declarations say `@stability stable` on these names
and on no others.
