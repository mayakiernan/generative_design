/** Small page helpers shared by the Stools screens. */

/** The cut sheet for on-screen preview: fills the parts, and draws the engraving on top of them. */
export function previewSvg(svg: string) {
  const engrave = /<g id="engrave">[\s\S]*?<\/g>/.exec(svg)?.[0] ?? '';
  return svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/width="[^"]*mm" height="[^"]*mm"/, 'width="100%"').replace(engrave, '').replace('</svg>', `${engrave}</svg>`);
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
