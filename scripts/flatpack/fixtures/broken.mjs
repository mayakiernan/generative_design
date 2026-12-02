// A design file with a mistake on line 6, to check that errors point at it.
export function build(fp) {
  const {shape: s, t} = fp;
  const seat = fp.plate('seat', {plane: 'xy', at: 300 - t / 2, outline: s.circle(150), role: 'seat'});
  const leg = fp.plate('leg', {plane: 'xz', at: 0, outline: s.rect(-100, 0, 100, 300), role: 'support'});
  fp.tab(leg, seat, {tabs: notDefined});
}
