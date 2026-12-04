/** The stool in 3D: every part extruded from its cut outline to the plywood's thickness. Drag to turn, pinch to zoom. */
import {useEffect, useRef} from 'react';
import * as THREE from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {contains, type Region} from '../../flatpack/region';
import {material, type Build, type Part} from '../../stools2/engine';

const signed = (l: [number, number][]) => l.reduce((s, a, i) => { const b = l[(i + 1) % l.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;

function shapes(r: Region): THREE.Shape[] {
  const outs = r.filter(l => signed(l) > 0), holes = r.filter(l => signed(l) <= 0);
  return outs.map(o => {
    const s = new THREE.Shape(o.map(([x, y]) => new THREE.Vector2(x, y)));
    for (const h of holes) if (contains([o], h[0])) s.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
    return s;
  });
}

const COLORS: Record<Part['role'], number> = {seat: 0xd9b98c, leg: 0xcfa874, stretcher: 0xc49a63, key: 0x9c7446};

function partMesh(p: Part, t: number): THREE.Mesh {
  const g = new THREE.ExtrudeGeometry(shapes(material(p)), {depth: t, bevelEnabled: false, curveSegments: 1});
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({color: COLORS[p.role], roughness: 0.85, side: THREE.DoubleSide}));
  const M = new THREE.Matrix4();
  // Shape (a, b) extruded along c, into world (x, y, z) with z up.
  if (p.normal === 'z') M.set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, p.offset - t / 2, 0, 0, 0, 1);
  else if (p.normal === 'x') M.set(0, 0, 1, p.offset - t / 2, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);
  else M.set(1, 0, 0, 0, 0, 0, 1, p.offset - t / 2, 0, 1, 0, 0, 0, 0, 0, 1);
  m.applyMatrix4(M);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({color: 0x3a2c1c, transparent: true, opacity: 0.55}));
  m.add(edges);
  return m;
}

export function View3D({b}: {b: Build}) {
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
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a66, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(600, -900, 1400); scene.add(sun);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(520, 64), new THREE.MeshBasicMaterial({color: 0xeeeae2}));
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
    for (const p of b.parts) c.group.add(partMesh(p, b.t));
    const box = new THREE.Box3().setFromObject(c.group);
    if (!box.isEmpty()) { const ctr = box.getCenter(new THREE.Vector3()); c.controls.target.set(ctr.x, ctr.y, ctr.z * 0.8); }
  }, [b]);

  return <div className="d2-3d" ref={host} aria-label="3D view of the stool: drag to turn it, pinch to zoom" />;
}
