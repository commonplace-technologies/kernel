import { describe, expect, it } from 'vitest';
import { readIfcDocument } from './ifcDocument';

/** A file whose model is georeferenced to UTM zone 32 (the figures of the standard's geographic referencing example). */
const file = (extra: string) => new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-10T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,#14);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#14=IFCDIRECTION((0.,1.));
#20=IFCSITE('1BPCQAtTW7GhKrUF$Sytrr',$,'Site',$,$,$,$,$,.ELEMENT.,(49,5,44,124),(8,26,1,320000),113.7,$,$);
${extra}
ENDSEC;
END-ISO-10303-21;
`);

describe('IFC georeference: where the model stands, as the file states it', () => {
    it('reads the map conversion, its coordinate system, the site and true north', () => {
        const read = readIfcDocument(file(`#30=IFCPROJECTEDCRS('EPSG:25832','UTM in band 32','ETRS89',$,'UTM','UTM32',$);
 #31=IFCMAPCONVERSION(#10,#30,458658.78,5438232.79,113.7,0.270600445976,0.962691746426,$);`));
        if (!read.ok) throw new Error(read.error.message);
        const g = read.document.georeference();
        expect(g.mapConversion).toMatchObject({ eastings: 458658.78, northings: 5438232.79, orthogonalHeight: 113.7, xAxisAbscissa: 0.270600445976, xAxisOrdinate: 0.962691746426, scale: 1 });
        expect(g.crs).toMatchObject({ name: 'EPSG:25832', geodeticDatum: 'ETRS89', mapProjection: 'UTM', mapZone: 'UTM32', verticalDatum: null });
        expect(g.site!.latitude).toBeCloseTo(49 + 5 / 60 + 44.000124 / 3600, 12);
        expect(g.site!.longitude).toBeCloseTo(8 + 26 / 60 + 1.32 / 3600, 12);
        expect(g.site!.elevation).toBe(113.7);
        expect(g.worldCoordinateSystem).toEqual({ origin: [0, 0, 0], axis: null, refDirection: null });
        expect(g.trueNorth).toEqual([0, 1]);
    });

    it('says plainly when the file states none', () => {
        const read = readIfcDocument(file(''));
        if (!read.ok) throw new Error(read.error.message);
        const g = read.document.georeference();
        expect(g.mapConversion).toBeNull();
        expect(g.crs).toBeNull();
    });
});
