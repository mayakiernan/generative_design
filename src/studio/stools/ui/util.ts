/** Small page helpers shared by the Stools screens. */

/** The cut sheet for on-screen preview: fills the parts, and draws the engraving on top of them. */
/** The cut file for the page: scaled to fit, engraving on top, and an outlined sheet's edge drawn under the parts. */
export function previewSvg(svg: string, outline?: [number, number][] | null, keepOut?: [number, number][][]) {
  const engrave = /<g id="engrave">[\s\S]*?<\/g>/.exec(svg)?.[0] ?? '';
  const path = (l: [number, number][]) => `M${l.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;
  const edge = (outline?.length ? `<path class="fp-sheet-edge" d="${path(outline)}"/>` : '') + (keepOut ?? []).map(l => `<path class="fp-sheet-defect" d="${path(l)}"/>`).join('');
  return svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/width="[^"]*mm" height="[^"]*mm"/, 'width="100%"').replace(engrave, '').replace('<g id="cut">', `${edge}<g id="cut">`).replace('</svg>', `${engrave}</svg>`);
}

export function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** A file-name-safe version of a design's name. */
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'stool';

export const when = (t: number) => new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
