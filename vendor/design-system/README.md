# Commonplace design system: tokens and typeface

The house style the published pages use: the API reference (through
`docs/reference-theme/house.css`) and the testbed
(`examples/kernel/testbed/`).

Every file is copied with its comments removed.

- `tokens/commonplace.css`: the design tokens and base styles. Colors,
  type, spacing and the light and
  dark themes are all here; a page names these variables and declares no
  color, font or radius of its own.
- `web/house.css`: the component classes (buttons, selects, segmented
  controls, the top nav, the footer bar, floating islands) the testbed's
  chrome is built from, as plain classes on native elements.
- `navigation/`: the camera navigation law as data: which mouse button
  orbits, pans or zooms (`navigationPresets.ts`), what a wheel event came
  from (`wheelSource.ts`), and when a right press is a click or a drag
  (`rightPressArbiter.ts`). The testbed's view reads them; how the camera
  moves is the view's own.
- `render/`: the display styles as data (`displayStyles.ts`: the Technical
  style's pens, paper light and tokens) and the scale bar's lengths and
  lettering (`scaleBar.ts`).
- `fonts/`: Commonplace Gothic, a modified version of Routed Gothic, under
  the SIL Open Font License 1.1 (`fonts/OFL.txt`).
- `VERSION`: the design system release these files come from.

The files are copied, not edited here: a change to the house style comes as
a new copy of a later release.
