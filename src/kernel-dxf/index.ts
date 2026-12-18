// The DXF package's entry: writes a flat drawing, or a page of a paper
// model, as a DXF file with its curves as the entities they are, and reads
// a DXF file back as a flat drawing. It uses the kernel package a consumer
// has installed (its `./step-support` entry), never a second copy. Each
// name is also in host code, which `npm run check:api` keeps equal to the
// tags.
export { drawDxf, PAGE_DXF_TEXT_BY_KIND, paperPageDxf, readDxf, writeDxf } from '../core/dxfApi';
export type { DxfDrawResult, DxfDrawing, DxfEntity, DxfLayer, DxfPoint, DxfReadResult, DxfUnits, DxfWriteResult, PageDxfLayers } from '../core/dxfApi';
