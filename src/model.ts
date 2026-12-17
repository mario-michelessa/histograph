export const UNDATED = -32768;
export const HIDDEN = 65535;
export const STRIDE = 16;
export const FACETS = {
  continent: 'Continent', region: 'Region', country: 'Country', polity: 'Polity / era',
  occupation: 'Occupation', gender: 'Gender', reach: 'Wikipedia reach',
} as const;
export type Facet = keyof typeof FACETS;
export type Term = { facet: Facet | 'edition'; id: number; exclude?: boolean };
export type Clause = Term[];
export type Range = [number, number];
export type Mode = 'points' | 'count' | 'share' | 'map' | 'atlas';
export type Bin = { start: number; end: number };
export type Metadata = {
  version: number; rows: number; dated: number; approximate: number; minYear: number; maxYear: number;
  yearOffsets: number[]; labels: Record<Facet | 'edition', string[]>; regionParents: number[];
};
export type Request = { id: number; grouping: Facet; clauses: Clause[]; range: Range; selectionVersion: number; linkedOnly:boolean };
export type Summary = {
  id: number; key: string; bins: Bin[]; first: number; last: number; includeUndated: boolean;
  counts: Uint32Array; undated: Uint32Array; totals: Uint32Array; codes?: Uint16Array;
};

const names = new Intl.DisplayNames('en', { type: 'language' });
export const number = new Intl.NumberFormat('en').format;
export const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format;
export const yearLabel = (year: number) => year < 0 ? `${number(-year)} BCE` : String(year);
export const rangeLabel = ([from, to]: Range) => from === to ? yearLabel(from) : `${yearLabel(from)}–${yearLabel(to)}`;
export const termLabel = (meta: Metadata, { facet, id }: Term) => facet === 'edition' ? names.of(meta.labels.edition[id]) ?? meta.labels.edition[id] : meta.labels[facet][id];
export const termKey = ({ facet, id }: Term) => `${facet}:${id}`;

export const PALETTES = {
  Atlas: ['#38668c', '#b34655', '#237d69', '#75578a', '#a65828', '#5c7438', '#387c89', '#925270', '#896c23', '#535998', '#4d7362'],
  Bright: ['#4052e8', '#ec416e', '#008a82', '#a844db', '#d25c0b', '#218a4b', '#067cd1', '#db318e', '#977009', '#655ddd', '#008aab'],
  Earth: ['#53767b', '#ac593d', '#556b42', '#79556b', '#9b6c2f', '#456b58', '#596386', '#90565c', '#777642', '#726083', '#875b44'],
  'High contrast': ['#0072b2', '#bb4b00', '#007f64', '#974575', '#8b6800', '#3479a0', '#7b4cb2', '#a6334c', '#3e7936', '#615542', '#404754'],
} as const;

export type Palette = keyof typeof PALETTES;
export type ColorResolver = (id: number) => string;

export function categoryColor(id: number, neutral: boolean, dark = false, name: Palette = 'Atlas') {
  const palette = PALETTES[name];
  const color = neutral ? '#758398' : palette[id % palette.length];
  if (!dark) return color;
  return '#' + [1, 3, 5].map(index => {
    const value = parseInt(color.slice(index, index + 2), 16);
    return Math.round(value + (255 - value) * .32).toString(16).padStart(2, '0');
  }).join('');
}

export function otherColor(dark: boolean) { return dark ? '#aeb9cb' : '#465366'; }

export function makeBins([start, end]: Range) {
  const span = end - start + 1;
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000].find(value => span / value <= 72) ?? 1000;
  const bins: Bin[] = [];
  for (let year = start; year <= end; year += step) bins.push({ start: year, end: Math.min(year + step - 1, end) });
  return { bins, step };
}
