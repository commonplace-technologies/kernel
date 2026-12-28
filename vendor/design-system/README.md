# Commonplace design system

The house style the published pages use: the API reference (through
`docs/reference-theme/house.css`), the corpus report and the testbed
(`examples/kernel/testbed/`).

`scripts/vendor-design-system.mjs` writes every file here from the
design system release named in `VERSION`, with its comments removed. The
files are not edited here: a change to the house style comes as a new run
of that script on a later release.

- `tokens/commonplace.css`: the design tokens and base styles. Colors,
  type, spacing and the light and dark themes are all here; a page names
  these variables and declares no color, font or radius of its own.
- `web/src/house.css`: the component classes (buttons, selects, segmented
  controls, the top nav, the footer bar, floating islands) the testbed's
  chrome is built from, as plain classes on native elements.
- `view3d/src/`: 3D View, the house's model view, and the modules it
  imports. It owns the camera, the house navigation and its keys, the
  Technical display style, the grid, the lettered world axes, the ground
  scale bar and the view's name in the corner. The testbed's `view.ts`
  hands it what the run worker drew.
- `navigation/src/` and `render/src/`: the navigation law and the display
  styles as data, which 3D View reads.
- `fonts/`: Commonplace Gothic, a modified version of Routed Gothic
  (`fonts/OFL.txt`), and Source Serif 4 (`fonts/OFL-SourceSerif4.txt`),
  both under the SIL Open Font License 1.1.
- `VERSION`: the design system release these files come from.
