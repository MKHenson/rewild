/** A flow in cubic metres a second, as m³/s from 1 up and L/s below. */
export function formatFlow(flow: number): string {
  if (flow >= 1) return `${flow.toFixed(1)} m³/s`;
  if (flow >= 0.01) return `${(flow * 1000).toFixed(0)} L/s`;
  return `${(flow * 1000).toFixed(1)} L/s`;
}
