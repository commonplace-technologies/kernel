# @commonplace-technologies/kernel-cityjson

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: CityJSON import. Experimental in
0.2.

[What to expect from kernel-cityjson](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-cityjson/EXPECTATIONS.md)
says, in plain terms, what the package reads, what it changes or refuses,
and how it is tested.

CityJSON is the JSON encoding of the OGC CityGML data model for 3D city
models ([specification](https://www.cityjson.org/specs/)). City models
of buildings, terrain, roads, water and trees are published in it, the
Netherlands' 3D BAG among them, and CityGML files convert to it. This
package brings those buildings and that terrain in as context to design
against.

```ts
import { loadKernel } from '@commonplace-technologies/kernel';
import { readCityJson } from '@commonplace-technologies/kernel-cityjson';

await loadKernel(); // once, before the first read

const read = await readCityJson(text); // the file's text, or its bytes as a Uint8Array
if (!read.ok) throw new Error(`${read.error.code}: ${read.error.message}`);
for (const object of read.objects) {
    // object.type is the city object's kind (Building, TINRelief, …),
    // object.attributes its attributes, object.parents and object.children its hierarchy.
    for (const body of object.bodies) {
        // body.model is a kernel Model in meters, about its own middle;
        // body.matrix places it in the file's frame, about read.origin.
        // body.surfaceTypes names each face's semantic surface (RoofSurface, WallSurface, …).
    }
}
// read.origin is the map point the frame stands about, in the file's unit;
// read.crs is the file's reference system, as the file names it.
```

- `readCityJson` reads CityJSON 1.0, 1.1 and 2.0, and CityJSON text
  sequences (`.city.jsonl`). It reads surfaces and solids (`MultiSurface`,
  `CompositeSurface`, `Solid`, `MultiSolid`, `CompositeSolid`) and geometry
  instances of templates. Each object comes in at its highest level of
  detail unless you pass `lod`; `select` picks objects by kind or by id.
- Far from the origin, nothing is rounded away. A city's coordinates are
  hundreds of kilometers from its reference system's origin, so each body
  is a mesh about its own middle, and its matrix places it relative to one
  origin for the whole file: the file's `transform.translate`, or the one
  you pass as `origin`, so that several files share one frame. The kernel
  does no map projection or datum conversion; a file in degrees (such as
  EPSG:4979) is refused.
- Every change is in `ledger`: a surface that is not flat comes in as
  triangles on its own corners, a solid that does not close comes in as a
  sheet, and what is not read (points, lines, appearances, other levels of
  detail) is counted.
- Tested against the CityJSON specification's example files, and read on
  real city models: the 3D BAG, Delft, Den Haag, Rotterdam, Zürich and
  Montréal.

`@commonplace-technologies/kernel` is a peer dependency.
