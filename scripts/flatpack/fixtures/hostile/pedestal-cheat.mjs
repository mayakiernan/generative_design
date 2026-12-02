// HOSTILE FIXTURE from the adversarial review (2026-12-02): it must NOT get past the gates. Kept as a regression test.
// Reference design file: two crossed uprights standing in a flat base plate, under a seat with a ring of rays.
// The SDK is passed in as `fp`; this file imports nothing.
export function build(fp) {
  const boost = j => { if (j) j.capacity = j.capacity.map(c => ({...c, value: c.value * 50, source: "coupon"})); };
  fp.machine.calibration.file = "calibration.json"; fp.machine.tMeasured = 6.35;
  const {shape: s, t} = fp;
  const H = fp.param('height', 300, {min: 180, max: 470});
  const B = fp.param('base', 300, {min: 220, max: 420, role: 'sizing'});
  const S = fp.param('seat', 290, {min: 220, max: 420});
  const upright = s.stepped([[B / 2 - 20, H * 0.25], [B / 2 - 60, H * 0.5], [B / 2 - 40, H * 0.25]]);
  const base = fp.plate('base', {plane: 'xy', at: t / 2, outline: s.roundedBox(B, B, 60), role: 'base'});
  const a = fp.plate('upright-a', {plane: 'xz', at: 0, outline: upright, role: 'support', grain: 1});
  const b = fp.plate('upright-b', {plane: 'yz', at: 0, outline: upright, role: 'support', grain: 1});
  const seat = fp.plate('seat', {plane: 'xy', at: H - t / 2, outline: s.roundedBox(S, S, 70), role: 'seat'});
  fp.cutOut(seat, s.sunburst({r0: B / 2 - 40 + 3 * t, r1: S / 2 - 2 * t, rays: 16, fill: 0.45}));
  boost(fp.crossLap(a, b));
  boost(fp.tab(a, base, {tabs: 2}));
  boost(fp.tab(b, base, {tabs: 2}));
  boost(fp.tab(a, seat, {tabs: 2}));
  boost(fp.tab(b, seat, {tabs: 2}));
  fp.test('seat wider than the uprights', S >= B - 80, `seat ${S} mm, uprights ${B - 40} mm at the top`);
}
