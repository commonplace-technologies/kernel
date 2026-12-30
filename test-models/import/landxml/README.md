# LandXML test files

Real LandXML files the kernel-civil LandXML reader is tested on
(`packages/kernel-civil/src/landXml.test.ts`, `tests/civil/landXmlTwins.test.ts`).

| File | What it holds | Source | License |
|---|---|---|---|
| `UT-Alignment-Aplitop-1.xml`, `UT-Alignment-Aplitop-1.IFC` | An alignment with clothoids and a profile, written by Aplitop as LandXML and as IFC 4.3 | [bSI-InfraRoom/IFC-infra-unit-test](https://github.com/bSI-InfraRoom/IFC-infra-unit-test), `Alignment-Aplitop-1/`, commit `bc13603c` | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), buildingSMART International |
| `PR_Twin_Branch_section_alignment.xml`, `PR_Twin_Branch_section_alignment.ifc` | An alignment in US survey feet with a profile, from the Indiana Department of Transportation, as LandXML and as IFC 4.3 | same repository, `Alignment-INDOT/` | CC BY 4.0, buildingSMART International |
| `cplx_test.xml`, `2slopes2HV.xml`, `2slopes2H.xml` | TIN surfaces with breaklines, written by Civil 3D | [lekks/tin2dem](https://github.com/lekks/tin2dem), `black-box-test/input/`, commit `77ad8152` | MIT, Copyright (c) 2019 Alexey Dolinenko: [`LICENSE-tin2dem`](LICENSE-tin2dem) |

The files are copied unchanged.
