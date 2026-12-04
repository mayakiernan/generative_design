/** Utilisation → colour: green while low, yellow by 0.8, red at 1, dark red past it. One scale everywhere. */
const STOPS: [number, [number, number, number]][] = [[0, [86, 170, 110]], [0.5, [180, 205, 90]], [0.8, [240, 200, 60]], [1, [220, 70, 50]], [1.6, [120, 20, 30]]];
export function heatColor(u: number): string {
  const v = Math.max(0, Math.min(1.6, u));
  for (let i = 1; i < STOPS.length; i++) if (v <= STOPS[i][0]) {
    const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i], f = (v - a) / (b - a);
    return `rgb(${ca.map((c, k) => Math.round(c + (cb[k] - c) * f)).join(',')})`;
  }
  return 'rgb(120,20,30)';
}
export const BAND_TEXT = {low: 'Low', moderate: 'Moderate', high: 'High', over: 'Over strength'} as const;
