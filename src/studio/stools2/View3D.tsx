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

function partMesh(p: Part, t: number, outline = false): THREE.Mesh {
  const g = new THREE.ExtrudeGeometry(shapes(material(p)), {depth: t, bevelEnabled: false, curveSegments: 1});
  const plain = outline ? new THREE.MeshBasicMaterial({color: 0xffffff, side: THREE.DoubleSide}) : new THREE.MeshStandardMaterial({color: COLORS[p.role], roughness: 0.85, side: THREE.DoubleSide});
  const m = new THREE.Mesh(g, plain);
  const M = new THREE.Matrix4();
  // Shape (a, b) extruded along c, into world (x, y, z) with z up.
  if (p.legPose) {
    const {x, y, dx, dy} = p.legPose;
    M.set(dx, 0, dy, x - dy * t / 2, dy, 0, -dx, y + dx * t / 2, 0, 1, 0, 0, 0, 0, 0, 1);
  } else if (p.connectorFrame) {
    const {u, z, du, dz, key} = p.connectorFrame;
    if (key && p.normal === 'y') M.set(1, 0, 0, 0, 0, -dz, du, u - du * t / 2, 0, du, dz, z - dz * t / 2, 0, 0, 0, 1);
    else if (key) M.set(0, -dz, du, u - du * t / 2, 1, 0, 0, 0, 0, du, dz, z - dz * t / 2, 0, 0, 0, 1);
    else if (p.normal === 'y') M.set(1, 0, 0, 0, 0, du, -dz, u + dz * t / 2, 0, dz, du, z - du * t / 2, 0, 0, 0, 1);
    else M.set(0, du, -dz, u + dz * t / 2, 1, 0, 0, 0, 0, dz, du, z - du * t / 2, 0, 0, 0, 1);
  }
  else if (p.normal === 'z') M.set(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, p.offset - t / 2, 0, 0, 0, 1);
  else if (p.normal === 'x') M.set(0, 0, 1, p.offset - t / 2, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);
  else M.set(1, 0, 0, 0, 0, 0, 1, p.offset - t / 2, 0, 1, 0, 0, 0, 0, 0, 1);
  m.applyMatrix4(M);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({color: outline ? 0x171417 : 0x373737, transparent: !outline, opacity: outline ? 1 : 0.55}));
  m.add(edges);
  return m;
}

function disposeParts(group: THREE.Group) {
  for (const part of [...group.children]) {
    part.traverse(node => {
      if (!(node instanceof THREE.Mesh || node instanceof THREE.LineSegments)) return;
      node.geometry.dispose();
      for (const surface of Array.isArray(node.material) ? node.material : [node.material]) {
        if (surface instanceof THREE.MeshStandardMaterial) surface.map?.dispose();
        surface.dispose();
      }
    });
    group.remove(part);
  }
}

export function View3D({b, heats, outline = false, exploded = false, label}: {b: Build; heats?: Heat[]; outline?: boolean; exploded?: boolean; label?: string}) {
  const host = useRef<HTMLDivElement>(null);
  const meshes = useRef(new Map<number, THREE.Mesh>());
  const ctx = useRef<{scene: THREE.Scene; group: THREE.Group; render: () => void; camera: THREE.PerspectiveCamera; controls: OrbitControls; frame: () => void} | null>(null);

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 10, 20000);
    camera.up.set(0, 0, 1);
    camera.position.set(950, -1100, outline ? 1080 : 700);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x858585, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(600, -900, 1400); scene.add(sun);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(520, 64), new THREE.MeshBasicMaterial({color: 0xdff3eb}));
    if (!outline) scene.add(floor);
    const group = new THREE.Group(); scene.add(group);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !outline; controls.maxPolarAngle = Math.PI * 0.49;
    let raf = 0;
    const render = () => { renderer.render(scene, camera); };
    const tick = () => { raf = requestAnimationFrame(tick); controls.update(); render(); };
    const frame = () => {
      if (!outline || !group.children.length) return;
      const sphere = new THREE.Box3().setFromObject(group).getBoundingSphere(new THREE.Sphere());
      if (!sphere.radius) return;
      const direction = camera.position.clone().sub(controls.target).normalize();
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const limitingFov = Math.atan(Math.tan(halfFov) * Math.min(1, camera.aspect));
      controls.target.copy(sphere.center);
      camera.position.copy(sphere.center).addScaledVector(direction, sphere.radius / Math.sin(limitingFov) * 1.04);
      controls.update();
      render();
    };
    const size = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = Math.max(1, w) / Math.max(1, h);
      camera.updateProjectionMatrix();
      frame();
    };
    const ro = new ResizeObserver(size); ro.observe(el); size();
    if (outline) controls.addEventListener('change', render); else tick();
    ctx.current = {scene, group, render, camera, controls, frame};
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      disposeParts(group);
      floor.geometry.dispose();
      floor.material.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      ctx.current = null;
    };
  }, [outline]);

  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    disposeParts(c.group);
    meshes.current.clear();
    const crossLap = b.joints.find(joint => joint.kind === 'cross-lap');
    for (const p of b.parts) {
      const mesh = partMesh(p, b.t, outline);
      meshes.current.set(p.id, mesh);
      if (exploded) {
        if (p.role === 'seat') mesh.position.z += b.heightMm * (crossLap ? 0.55 : 0.2);
        // The first cross-lap panel has its slot opening down, so it drops onto the second.
        if (p.id === crossLap?.a) mesh.position.z += b.heightMm * 0.36;
        const tenon = p.legPose && b.joints.find(j => j.kind === 'tenon' && j.a === p.id);
        const receiver = tenon && b.parts.find(part => part.id === tenon.b)?.legPose;
        if (p.legPose && receiver) {
          const {x, y, dx, dy} = p.legPose;
          const direction = Math.sign((x - receiver.x) * dx + (y - receiver.y) * dy);
          mesh.position.x += direction * dx * b.heightMm * 0.16;
          mesh.position.y += direction * dy * b.heightMm * 0.16;
        }
        if (p.role === 'stretcher') {
          const distance = b.heightMm * 0.49;
          if (p.normal === 'x') mesh.position.x += distance;
          else mesh.position.y += distance;
          const {lo, hi} = rbounds(p.body);
          const z = (lo[1] + hi[1]) / 2;
          const guidePoints = [lo[0], hi[0]].flatMap(along => p.normal === 'x'
            ? [new THREE.Vector3(p.offset, along, z), new THREE.Vector3(p.offset + distance, along, z)]
            : [new THREE.Vector3(along, p.offset, z), new THREE.Vector3(along, p.offset + distance, z)]);
          const guides = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(guidePoints),
            new THREE.LineDashedMaterial({color: 0x81a4ba, dashSize: 9, gapSize: 8}));
          guides.computeLineDistances();
          c.group.add(guides);
        }
      }
      c.group.add(mesh);
    }
    if (b.crossbarPreview) {
      const mesh = partMesh(b.crossbarPreview, b.t);
      if (mesh.material instanceof THREE.MeshStandardMaterial) mesh.material.color.setHex(0x81a4ba);
      c.group.add(mesh);
    }
    if (outline) { c.frame(); return; }
    const box = new THREE.Box3().setFromObject(c.group);
    if (!box.isEmpty()) { const ctr = box.getCenter(new THREE.Vector3()); c.controls.target.set(ctr.x, ctr.y, ctr.z * 0.8); }
  }, [b, outline, exploded]);

  useEffect(() => {
    if (outline) return;
    const byPart = new Map((heats ?? []).map(heat => [heat.part, heat]));
    for (const part of b.parts) {
      const mesh = meshes.current.get(part.id);
      if (!mesh) continue;
      const previous = mesh.material;
      const base = Array.isArray(previous) ? previous[1] : previous;
      const heat = byPart.get(part.id);
      mesh.material = heat ? [heatMaterial(part, heat), base] : base;
      if (Array.isArray(previous) && previous[0] instanceof THREE.MeshStandardMaterial) {
        previous[0].map?.dispose();
        previous[0].dispose();
      }
    }
  }, [b, heats, outline, exploded]);

  return <div className="d2-3d" ref={host} aria-label={label ?? "3D view of the stool: drag to turn it, pinch to zoom"} />;
}
