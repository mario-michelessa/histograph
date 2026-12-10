import type { Range, Summary } from './model';

export function makeHistogram(summary: Summary, range: Range, display: number[], other: number[], logScale: boolean) {
  const span = range[1] - range[0] + 1;
  const size = summary.totals.length;
  const bins = summary.bins.map((bin, index) => ({
    left: .94 * (bin.start - range[0]) / span,
    right: .94 * (bin.end - range[0] + 1) / span,
    counts: summary.counts.subarray(index * size, (index + 1) * size),
  }));
  if (summary.includeUndated) bins.push({ left: .95, right: 1, counts: summary.undated });

  const totals = bins.map(bin => bin.counts.reduce((sum, count) => sum + count, 0));
  const highest = Math.max(1, ...totals);
  const exponent = Math.ceil(Math.log10(highest));
  const ceiling = 10 ** exponent;
  const scale = (value: number) => Math.log10(1 + value) / Math.log10(1 + ceiling);
  const ticks = [0, ...Array.from({ length: exponent + 1 }, (_, index) => 10 ** index)]
    .map(value => ({ value, position: scale(value) }));

  return {
    ticks,
    bins: bins.map(({ left, right, counts }, index) => {
      const total = totals[index];
      const height = (value: number) => logScale ? scale(value) : value / (total || 1);
      let cumulative = 0;
      const segments = display.flatMap(id => {
        const count = id === -1 ? other.reduce((sum, group) => sum + counts[group], 0) : counts[id];
        if (!count) return [];
        const bottom = height(cumulative);
        cumulative += count;
        return [{ id, bottom, top: height(cumulative) }];
      });
      return { left, right, segments };
    }),
  };
}

export type Histogram = ReturnType<typeof makeHistogram>;
