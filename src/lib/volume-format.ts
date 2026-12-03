/**
 * Volume formatting — one rule everywhere: a missing volume is "N/A",
 * never 0 and never a fabricated estimate. A real zero (a bar that
 * genuinely traded nothing) still formats as 0.
 */

/** The volume scale's axis labels: whole units, then 253.86K / 1.2M / 3.4B. Small volumes keep two decimals — a real 0.31 must never round to a "0" on the axis. */
export function axisVolume(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(2)}K`;
  if (v === 0) return "0";
  return v.toFixed(abs < 10 ? 2 : 0);
}

/** The legend / data-window volume: 1.23 K, 1.20 M, 3.40 B — or N/A when missing.
 * `precision` is the Volume indicator's Precision setting ("Default" or
 * "0"–"8"); "Default" keeps the historical 2-decimal behaviour. */
export function compactVolume(v: number | null, precision: string = "Default"): string {
  if (v == null) return "N/A";
  const p = precision !== "Default" && /^[0-8]$/.test(precision) ? Number(precision) : null;
  const f = (x: number, unit: string) => (p == null ? `${x.toFixed(2)} ${unit}` : `${x.toFixed(p)} ${unit}`);
  if (v >= 1e9) return f(v / 1e9, "B");
  if (v >= 1e6) return f(v / 1e6, "M");
  if (v >= 1e3) return f(v / 1e3, "K");
  return p == null ? v.toFixed(v < 10 ? 2 : 0) : v.toFixed(p);
}
