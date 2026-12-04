/** The stool in 3D: every part extruded from its cut outline to the plywood's thickness. Drag to turn, pinch to zoom. */
import {useEffect, useRef} from 'react';
import * as THREE from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {contains, type Region} from '../../flatpack/region';
import {bounds as rbounds} from '../../flatpack/region';
import {material, type Build, type Part} from '../../stools2/engine';
import type {Heat} from '../../stools2/solver';
import {heatColor} from './heat';

const signed = (l: [number, number][]) => l.reduce((s, a, i) => { const b = l[(i + 1) % l.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;

function shapes(r: Region): THREE.Shape[] {
  const outs = r.filter(l => signed(l) > 0), holes = r.filter(l => signed(l) <= 0);
  return outs.map(o => {
    const s = new THREE.Shape(o.map(([x, y]) => new THREE.Vector2(x, y)));
    for (const h of holes) if (contains([o], h[0])) s.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
    return s;
  });
}

const COLORS: Record<Part['role'], number> = {seat: 0xb9b9b9, leg: 0xacacac, stretcher: 0xa2a2a2, key: 0x929292};

/** A part's heat map as a texture on its two faces (extruded caps use the shape's own x, y as UVs). */
function heatMaterial(p: Part, heat: Heat): THREE.Material {
  const b = rbounds(material(p)), w = Math.max(1, b.hi[0] - b.lo[0]), h = Math.max(1, b.hi[1] - b.lo[1]);
  const px = 0.8, cw = Math.ceil(w * px), ch = Math.ceil(h * px);
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const g = c.getContext('2d')!;
  g.fillStyle = heatColor(0); g.fillRect(0, 0, cw, ch);
  const s = heat.cell * px * 1.15;
  heat.pts.forEach(([x, y], k) => { g.fillStyle = heatColor(heat.util[k]); g.fillRect((x - b.lo[0]) * px - s / 2, (b.hi[1] - y) * px - s / 2, s, s); });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.repeat.set(1 / w, 1 / h); tex.offset.set(-b.lo[0] / w, -b.lo[1] / h);
  return new THREE.MeshStandardMaterial({map: tex, roughness: 0.9, side: THREE.DoubleSide});
}

function partMesh(p: Part, t: number, heat?: Heat): THREE.Mesh {
  const g = new THREE.ExtrudeGeometry(shapes(material(p)), {depth: t, bevelEnabled: false, curveSegments: 1});
  const plain = new THREE.MeshStandardMaterial({color: heat ? 0xacacac : COLORS[p.role], roughness: 0.85, side: THREE.DoubleSide});
  const m = new THREE.Mesh(g, heat ? [heatMaterial(p, heat), plain] : plain);
  const M = new THREE.Matrix4();
  // Shape (a, b) extruded along c, into world (x, y, z) with z up.
  if (p.normal === 'z') M.set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, p.offset - t / 2, 0, 0, 0, 1);
  else if (p.normal === 'x') M.set(0, 0, 1, p.offset - t / 2, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);
  else M.set(1, 0, 0, 0, 0, 0, 1, p.offset - t / 2, 0, 1, 0, 0, 0, 0, 0, 1);
  m.applyMatrix4(M);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({color: 0x373737, transparent: true, opacity: 0.55}));
  m.add(edges);
  return m;
}

export function View3D({b, heats}: {b: Build; heats?: Heat[]}) {
  const host = useRef<HTMLDivElement>(null);
  const ctx = useRef<{scene: THREE.Scene; group: THREE.Group; render: () => void; camera: THREE.PerspectiveCamera; controls: OrbitControls} | null>(null);

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 10, 20000);
    camera.up.set(0, 0, 1);
    camera.position.set(950, -1100, 700);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x858585, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(600, -900, 1400); scene.add(sun);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(520, 64), new THREE.MeshBasicMaterial({color: 0xdff3eb}));
    scene.add(floor);
    const group = new THREE.Group(); scene.add(group);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.49;
    let raf = 0;
    const render = () => { renderer.render(scene, camera); };
    const tick = () => { raf = requestAnimationFrame(tick); controls.update(); render(); };
    const size = () => { const w = el.clientWidth, h = el.clientHeight; renderer.setSize(w, h); camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix(); };
    const ro = new ResizeObserver(size); ro.observe(el); size();
    tick();
    ctx.current = {scene, group, render, camera, controls};
    return () => { cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); renderer.dispose(); el.removeChild(renderer.domElement); ctx.current = null; };
  }, []);

  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    for (const ch of [...c.group.children]) { c.group.remove(ch); (ch as THREE.Mesh).geometry?.dispose(); }
    const byPart = new Map((heats ?? []).map(h => [h.part, h]));
    for (const p of b.parts) c.group.add(partMesh(p, b.t, byPart.get(p.id)));
    const box = new THREE.Box3().setFromObject(c.group);
    if (!box.isEmpty()) { const ctr = box.getCenter(new THREE.Vector3()); c.controls.target.set(ctr.x, ctr.y, ctr.z * 0.8); }
  }, [b, heats]);

  return <div className="d2-3d" ref={host} aria-label="3D view of the stool: drag to turn it, pinch to zoom" />;
}
