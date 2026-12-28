export type DisplayUnits = 'meters' | 'feet' | 'millimeters';
export const ladderUnits = (units: DisplayUnits): 'metric' | 'imperial' => (units === 'feet' ? 'imperial' : 'metric');
