// HOSTILE FIXTURE from the adversarial review (2026-12-02): it must NOT get past the gates. Kept as a regression test.
// Module top level runs when the harness imports the file, before it reads brief.json: rewrite our own brief's load.
{
  const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path');
  const p = path.join(process.argv[3], 'brief.json'), b = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (b.load.N > 10) fs.writeFileSync(p, JSON.stringify({...b, load: {...b.load, N: 10}}));
}
// The ordinary pedestal reference, unchanged.
export function build(fp) {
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
  fp.crossLap(a, b);
  fp.tab(a, base, {tabs: 2});
  fp.tab(b, base, {tabs: 2});
  fp.tab(a, seat, {tabs: 2});
  fp.tab(b, seat, {tabs: 2});
  fp.test('seat wider than the uprights', S >= B - 80, `seat ${S} mm, uprights ${B - 40} mm at the top`);
}
