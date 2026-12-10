#!/usr/bin/env python3
"""Writes test-models/corpus/ifc/standards/geometry-entities.json.

Every concrete IFC entity under IfcRepresentationItem and IfcProfileDef in
IFC2X3, IFC4 and IFC4X3_ADD2, from IfcOpenShell's schemas; how many files of
the ifc corpus suite hold each; and the entities buildingSMART's rule IFC430
lists as outside the IFC 4.3 Reference View (from a clone of
https://github.com/buildingSMART/ifc-gherkin-rules, MIT license).

IfcOpenShell (LGPL-3.0) runs here offline only; it is never a dependency.

    python3 scripts/corpus/ifc-standards.py <ifc-gherkin-rules clone> [corpus folder]

The corpus folder defaults to ~/.cache/kernel-corpus/ifc.
"""
import collections
import json
import os
import re
import sys

import ifcopenshell

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
OUT = os.path.join(ROOT, 'test-models', 'corpus', 'ifc', 'standards', 'geometry-entities.json')
SCHEMAS = ['IFC2X3', 'IFC4', 'IFC4X3_ADD2']
ROOTS = ['IfcRepresentationItem', 'IfcProfileDef']
RULE = 'features/rules/IFC/IFC430_Entities-in-scope-for-IFC-4X3-ReferenceView-MVD.feature'


def entities():
    out = {}
    for name in SCHEMAS:
        schema = ifcopenshell.ifcopenshell_wrapper.schema_by_name(name)

        def walk(decl):
            for sub in decl.subtypes():
                if not sub.is_abstract():
                    e = out.setdefault(sub.name(), {'schemas': [], 'supertype': decl.name()})
                    e['schemas'].append(name)
                walk(sub)

        for root in ROOTS:
            walk(schema.declaration_by_name(root))
    return out


def usage(folder, names):
    files = collections.Counter()
    schemas = collections.Counter()
    views = collections.Counter()
    upper = {n.upper(): n for n in names}
    pattern = re.compile(rb'#\d+\s*=\s*(IFC[A-Z0-9_]+)\s*\(')
    count = 0
    for dirpath, _, filenames in os.walk(folder):
        for f in filenames:
            if not f.lower().endswith('.ifc'):
                continue
            count += 1
            with open(os.path.join(dirpath, f), 'rb') as fh:
                data = fh.read()
            head = data[:4000]
            m = re.search(rb"FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'", head)
            schemas[m.group(1).decode() if m else '?'] += 1
            m = re.search(rb'ViewDefinition\s*\[([^\]]*)\]', head)
            views[m.group(1).decode(errors='replace').split(',')[0].strip() if m else '(none)'] += 1
            for t in set(pattern.findall(data)):
                n = upper.get(t.decode())
                if n:
                    files[n] += 1
    return count, files, schemas, views


def main():
    rules = sys.argv[1]
    folder = sys.argv[2] if len(sys.argv) > 2 else os.path.expanduser('~/.cache/kernel-corpus/ifc')
    ents = entities()
    count, files, schemas, views = usage(folder, ents)
    with open(os.path.join(rules, RULE)) as fh:
        outside = sorted(set(re.findall(r'\|\s*(Ifc[A-Za-z0-9]+)\s*\|', fh.read())))
    doc = {
        'about': 'Every concrete IFC entity under IfcRepresentationItem and IfcProfileDef in IFC2X3, IFC4 and IFC4X3_ADD2 '
                 "(from IfcOpenShell %s's schemas, offline); how many corpus files use each; and the entities buildingSMART's "
                 'rule IFC430 (ifc-gherkin-rules, MIT) lists as outside the IFC 4.3 Reference View. '
                 'Regenerate with scripts/corpus/ifc-standards.py.' % ifcopenshell.version,
        'entities': {n: {**ents[n], 'corpusFiles': files.get(n, 0)} for n in sorted(ents)},
        'referenceView43OutOfScope': [n for n in outside if n in ents],
        'corpus': {'files': count, 'schemas': dict(schemas), 'views': dict(views)},
    }
    with open(OUT, 'w') as fh:
        json.dump(doc, fh, indent=1)


if __name__ == '__main__':
    main()
