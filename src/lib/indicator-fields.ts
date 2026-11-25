/** Human labels for indicator parameters (legend value text + settings form). */
export const FIELDS: Record<string, { label: string; min?: number; max?: number; step?: number }> = {
  period: { label: "Length" },
  fast: { label: "Fast length" },
  slow: { label: "Slow length" },
  signal: { label: "Signal length" },
  stdDev: { label: "Standard deviations", max: 100, step: 0.1 },
  kPeriod: { label: "%K length" },
  dPeriod: { label: "%D length" },
  lineWidth: { label: "Line width", max: 4 },
  rows: { label: "Rows", max: 200 },
  valueArea: { label: "Value area (%)", max: 100 },
  height: { label: "Pane height (%)", min: 5, max: 75 },
};
