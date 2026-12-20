# What to expect from kernel-dxf

![Four paper models' flat patterns, written by kernel-dxf and read back by ezdxf](../../docs/kernel/figures/expectations/dxf-signature.png)

*Four paper models' flat patterns, written with `paperPageDxf` and `writeDxf`, then read and drawn by ezdxf, an independent DXF library. A can's lids are circles and a cone's rim is an arc (blue). A flat ellipse is an ellipse (green), and a tangent-developable strip's curved edges are splines (orange). No curve is a run of short lines. Dashed lines are folds.*

## What it is, and what it isn't

`kernel-dxf` reads and writes DXF, the drawing exchange format AutoCAD introduced in 1982. Laser cutters, CNC routers, plotters and almost every CAD program read it.

- **Export** writes a flat drawing as a DXF file. A page of a paper model comes out with its true curves: circles, arcs, ellipses and splines, each the entity it is, on layers named for what each line is (cut, mountain, valley, score and the rest).
- **Import** reads a DXF file's model space as a flat drawing. It can then draw that drawing into a kernel model with the kernel's own drawing verbs, where a closed outline becomes a face you can push into a solid.

It is a format for flat drawings, not for models. It doesn't read or write 3D solids, meshes or surfaces, and it doesn't keep dimensions, hatches or paper-space layouts. It is experimental in version 0.1, and the API may change.

Two promises shape everything below:

- **A curve goes out as the curve it is.** Nothing the kernel knows exactly is written as points along it. A curve with no closed form is a spline within a micron per meter of the part.
- **What isn't read or drawn is counted, not dropped quietly.** `skipped` counts every entity the reader left out, by type, and `notDrawn` counts every entity that couldn't be drawn exactly.

## How we expect it to be used

- **Cutting a paper model.** Send each page of a paper model to a laser cutter, a vinyl cutter or a plotter, cut lines on one layer and folds on others. The cutter follows true arcs and curves, not facets.
- **Flat parts for CNC.** Write the outline of a flat part for a CAM program the shop already owns.
- **Bringing in a 2D drawing to build on.** Read a plan, a profile or a part outline from another CAD program, draw it into the model, and push its closed outlines into solids.
- **Moving a drawing between programs.** Read a file, change it, and write it back out.

And these jobs it is not meant for:

- **3D exchange.** Use STEP (`kernel-step`) for solids.
- **Annotated drawings.** Dimensions, hatches, leaders, tables and images are counted and left out. Text is read and written, but text is not drawn into the model.
- **Very large drawings, drawn into a model.** Reading and writing are quick, but drawing slows as the model fills (see below).

## What you get back

`readDxf(file)` returns a promise of:

- **The drawing**: its unit, its layers (name, color, line type, line weight, and whether the layer plots), and its entities, each on its layer.
- **The version** of the file (for example, `AC1015` for AutoCAD 2000).
- **`ledger`**: every entity left out, by type and why, with how many (for example, `HATCH`, `DIMENSION`, `LINE (no length)`, `POLYLINE (not in the drawing's plane)`).

`drawDxf(model, drawing)` draws as one step of the model's history and returns how many entities it drew, `notDrawn` (those it couldn't draw exactly, by kind), and `refusals` (any entity a drawing verb refused, with the verb's sentence).

`writeDxf(drawing)` returns the file's `text` and a `ledger`: the unit, any line weight moved to the nearest of DXF's standard weights, and any text with characters the file cannot hold. A drawing it cannot write (a number that is not finite, a line weight below zero, a layer name DXF does not allow) is refused with `unwritable`, never thrown. `paperPageDxf(page)` turns a page of a paper model into a drawing to write.

## What it writes

- **AutoCAD 2000 DXF** (`AC1015`), in the drawing's unit, with the unit stated in the file.
- **LINE, CIRCLE, ARC, ELLIPSE, SPLINE** (rational when weighted), **LWPOLYLINE** with bulges (arcs between corners), and **TEXT**. Text of more than one line is **MTEXT**.
- **A paper model's page** puts each kind of line on its own layer: `cut` (red), `mountain`, `valley`, `flat`, `fold`, `score`, `guide`, `registration` and `text`. A tile page's parts are drawn whole, not cut at the tile's edge.
- **Your own layers.** `paperPageDxf(page, { layers })` puts each line and text on the layer you choose: by a line's type, a fold's angle or whether it is a flap's base, and by a text's kind (part number, seam number, fold angle, page number). Use it for a cutter's tool layers, or a drafting standard's names and weights on a view drawing. `PAGE_DXF_TEXT_BY_KIND` puts part numbers and seam numbers on layers of their own. A layer can carry a line weight (written as the nearest standard DXF weight) and can be set not to plot.
- **Curves as the entities they are.** A flat pattern's edge knows its true shape (`PatternEdge.curve`): a circle, an arc, an ellipse, or a Bézier curve fitted within a micron per meter of the part. Each is written as that entity.

## What it reads, and how

- **ASCII and binary DXF from R12 on.** Give a binary file as its bytes, not as a string.
- **LINE, CIRCLE, ARC, ELLIPSE, SPLINE, LWPOLYLINE and POLYLINE** (2D, with bulges), and **TEXT and MTEXT**. MTEXT's formatting codes are read as plain text: a paragraph break is a new line, and a stacked fraction is `a/b`.
- **Blocks, placed.** Each INSERT draws its block in place: moved, scaled, turned, mirrored, nested, and in rows and columns. A circle that an INSERT scales unevenly becomes an ellipse.
- **Mirrored entities.** An arc in a coordinate system that faces down, as mirrored CAD drawings write them, is read mirrored.
- **Files with something wrong.** A file that holds its entities in several sections is read whole, and anything a program left after the end of the file is ignored.

What it leaves out, and counts in `skipped`:

- entities out of the drawing's plane, 3D polylines and meshes;
- lines with no length, and circles and arcs with no radius;
- hatches, dimensions, leaders, tables, images, points, solids and other types;
- paper space.

## How a drawing is drawn into a model

`drawDxf` draws in the plane `z = 0`, in meters, with the same verbs a person drawing by hand would use. Ends that meet weld, and a closed loop becomes a face.

- **Lines and polylines** draw as lines, and a polyline's bulges as arcs.
- **Circles, arcs and whole ellipses** draw as themselves.
- **Splines of degree 1 to 3** are split into cubic Bézier pieces by Boehm's knot insertion, and each piece is drawn as a curve. A piece that is only a point is left out. A piece that closes on itself is split in two halves by de Casteljau subdivision.
- **A drawing with no unit** is read as millimeters unless you say otherwise.

What it can't draw exactly, and counts in `notDrawn`:

- **an elliptic arc** short of a whole turn;
- **a rational spline**, or one above degree 3.

The kernel's drawing verbs don't make these yet.

## What to expect from real files today

The model corpus has a `dxf` suite of 194 drawings made by other programs:

- **83 files from ezdxf's examples and tests** (MIT). They were made with AutoCAD, BricsCAD and other programs, and some are damaged on purpose.
- **13 files from dxf-parser's tests** (MIT).
- **98 drawings from LibreCAD's part library** (GPL-2.0, fetched to test against, never copied into the repository): electrical symbols, mechanical parts, plan symbols and drawing sheets.

Each file is read and held to ezdxf's reading of the same file, drawn into an empty model, and written back out and read again. The suite runs every night.

- **190 of 194 read.** The other four are fragments with no entities section, which ezdxf doesn't read either.
- **Every file read agrees with ezdxf, or the disagreement is explained.** Each read has the same entities of each kind and the same box. Six can't be held to ezdxf this way. Three of them are files ezdxf doesn't read. The other three were checked by hand: AutoCAD 2018 writes a text frame as a polyline of its own, and one test file gives several entities the same handle, the ID a DXF file names each entity by. In each, kernel-dxf reads the entity that is there.
- **Every file written back reads the same.** That is 189 of the 190; the last ran out of time while drawing, before its write step.
- **180 draw completely.** Five more have an elliptic arc or a rational spline, which the kernel doesn't draw yet; everything else in them is drawn.
- **96 of the 98 LibreCAD drawings pass every step.**
- **Five large drawings don't finish drawing in the test's time.** Four stop at five minutes: three pages of text set in many fonts, and a drawing sheet of 4,076 entities. The fifth, a large detail drawing, runs past half an hour. Reading them takes a moment.

## Where it may disagree with the original drawing

- **What isn't drawn is left out of the model, not approximated.** Hatches, dimensions and text don't appear in the model at all.
- **Line weights, colors by entity, and line-type scales** aren't kept. Layers keep their color and line type.
- **Text is placed by its alignment point and height.** The font and its exact layout belong to the program that shows it.
- **A drawing with no unit is a guess.** Millimeters is the default. Say otherwise if you know better.

## How it's tested, and how to report a file

Every file the tests write is read by [ezdxf](https://ezdxf.mozman.at) in its strict mode, audited, and checked entity by entity, on every pull request. The `dxf` corpus suite, described above, reads, draws and writes 194 drawings from other programs every night, and holds each one to its record.

**If a file reads or draws badly**, open an issue with the file (or a smaller one that shows the problem) and the program that wrote it. A file that reads badly goes into the corpus, so the fix stays fixed.
