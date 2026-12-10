import { HIDDEN, makeBins } from './model';
import type { Facet, Metadata, Request, Summary, Term } from './model';

let data: Uint32Array;
let meta: Metadata;
let key = '';
let codes: Uint16Array;
let selected: Uint8Array | null = null;

function value(facet: Facet, offset: number) {
  switch (facet) {
    case 'continent': return (data[offset + 3] >>> 8) & 255;
    case 'region': return (data[offset] >>> 16) & 255;
    case 'occupation': return data[offset] >>> 24;
    case 'country': return data[offset + 2] & 65535;
    case 'polity': return data[offset + 2] >>> 16;
    case 'gender': return data[offset + 3] & 255;
    case 'reach': {
      const count = data[offset + 3] >>> 16;
      return count < 2 ? count : count < 6 ? 2 : count < 20 ? 3 : 4;
    }
  }
}

function matches(term: Term, offset: number) {
  return term.facet === 'edition' ? (data[offset + 1] & (1 << term.id)) !== 0 : value(term.facet, offset) === term.id;
}

function summarize(request: Request): Summary {
  const { id, grouping, clauses, range } = request;
  const nextKey = JSON.stringify([grouping, clauses, request.selectionVersion]);
  const changed = key !== nextKey;
  if (changed) {
    key = nextKey;
    codes = new Uint16Array(meta.rows);
    for (let i = 0; i < codes.length; i++) {
      const offset = i * 4;
      let passes = selected === null || selected[i] !== 0;
      for (const clause of clauses) {
        if (!passes) break;
        const matched = clause.some(term => matches(term, offset));
        if (clause[0]?.exclude ? matched : !matched) { passes = false; break; }
      }
      codes[i] = passes ? value(grouping, offset) : HIDDEN;
    }
  }

  const [start, end] = range;
  const { bins, step } = makeBins(range);
  const groups = meta.labels[grouping].length;
  const counts = new Uint32Array(bins.length * groups);
  const totals = new Uint32Array(groups);
  const undated = new Uint32Array(groups);
  const first = meta.yearOffsets[start - meta.minYear];
  const last = meta.yearOffsets[end - meta.minYear + 1];
  const includeUndated = start === meta.minYear && end === meta.maxYear;
  for (let i = first; i < last; i++) {
    const group = codes[i];
    if (group === HIDDEN) continue;
    const year = (data[i * 4] << 16) >> 16;
    counts[Math.floor((year - start) / step) * groups + group]++;
    totals[group]++;
  }
  if (includeUndated) {
    for (let i = meta.dated; i < meta.rows; i++) {
      const group = codes[i];
      if (group === HIDDEN) continue;
      undated[group]++;
      totals[group]++;
    }
  }
  return { id, key, bins, first, last, includeUndated, counts, undated, totals, codes: changed ? codes.slice() : undefined };
}

self.onmessage = ({ data: message }: MessageEvent) => {
  if (message.type === 'init') {
    data = new Uint32Array(message.points);
    meta = message.meta;
    return;
  }
  if (message.type === 'selection') {
    selected = message.indices ? new Uint8Array(meta.rows) : null;
    if (selected) for (const index of message.indices) selected[index] = 1;
    return;
  }
  const result = summarize(message.request);
  const transfer = [result.counts.buffer, result.undated.buffer, result.totals.buffer];
  if (result.codes) transfer.push(result.codes.buffer);
  self.postMessage(result, { transfer });
};
