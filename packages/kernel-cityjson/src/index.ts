// The CityJSON package's entry: reads a CityJSON file's city objects into
// kernel bodies placed about a map point. It uses the kernel package a
// consumer has installed (its `./step-support` entry), never a second copy.
// Each name is also in host code, which `npm run check:api` keeps equal to
// the tags.
export { readCityJson } from './cityJsonApi';
export type { CityJsonBody, CityJsonObject, CityJsonReadOptions, CityJsonReadResult } from './cityJsonApi';
