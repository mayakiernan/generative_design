/** The stool in 3D: each plate a plywood slab (faces from its convex pieces, cut edges round every loop). */
import {useEffect, useMemo} from 'react';
import {Canvas} from '@react-three/fiber';
import {OrbitControls} from '@react-three/drei';
import * as THREE from 'three';
import type {PartView} from '../../../flatpack/view';

const FACE = ['#e8d6b3', '#e0c9a0', '#e6d1aa', '#dcc396', '#eadbbd'];
const EDGE = '#b89663';

function slab(p: PartView) {
  const {o, u, v, n} = p.frame, h = p.t / 2;
  const at = (q: [number, number], s: number) => [o[0] + u[0] * q[0] + v[0] * q[1] + n[0] * s, o[1] + u[1] * q[0] + v[1] * q[1] + n[1] * s, o[2] + u[2] * q[0] + v[2] * q[1] + n[2] * s];
  const face: number[] = [], faceN: number[] = [], side: number[] = [], sideN: number[] = [], lines: number[] = [];
  const nNeg = [-n[0], -n[1], -n[2]];
  for (const pc of p.pieces) for (let i = 1; i + 1 < pc.length; i++) {
    face.push(...at(pc[0], h), ...at(pc[i], h), ...at(pc[i + 1], h)); faceN.push(...n, ...n, ...n);
    face.push(...at(pc[0], -h), ...at(pc[i + 1], -h), ...at(pc[i], -h)); faceN.push(...nNeg, ...nNeg, ...nNeg);
  }
  for (const loop of p.loops) for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    // Outward for a counter-clockwise outer loop; holes wind the other way, so this points into the hole: also out of the material.
    const out = [(u[0] * dy - v[0] * dx) / l, (u[1] * dy - v[1] * dx) / l, (u[2] * dy - v[2] * dx) / l];
    const a0 = at(a, -h), b0 = at(b, -h), a1 = at(a, h), b1 = at(b, h);
    side.push(...a0, ...b0, ...b1, ...a0, ...b1, ...a1);
    for (let k = 0; k < 6; k++) sideN.push(...out);
    lines.push(...a1, ...b1, ...a0, ...b0);
  }
  const g = (pos: number[], nor: number[]) => { const x = new THREE.BufferGeometry(); x.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); x.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); return x; };
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
  return {face: g(face, faceN), side: g(side, sideN), lines: lg};
}

/** Stress colour: paper → lavender → plum at its limit → burgundy beyond. */
const RAMP: [number, string][] = [[0, '#f4f1ea'], [0.5, '#c9b6d6'], [1, '#7d4f86'], [1.25, '#6b1d2a']];
export function stressColor(u: number): string {
  const c = new THREE.Color();
  for (let i = 0; i + 1 < RAMP.length; i++) {
    const [a, ca] = RAMP[i], [b, cb] = RAMP[i + 1];
    if (u <= b || i + 2 === RAMP.length) return '#' + c.set(ca).lerp(new THREE.Color(cb), Math.max(0, Math.min(1, (u - a) / (b - a)))).getHexString();
  }
  return RAMP[RAMP.length - 1][1];
}

function Stool({parts, highlight, util}: {parts: PartView[]; highlight: number | null; util?: Record<number, number>}) {
  const geo = useMemo(() => parts.map(slab), [parts]);
  useEffect(() => () => geo.forEach(x => { x.face.dispose(); x.side.dispose(); x.lines.dispose(); }), [geo]);
  return (
    <group rotation={[-Math.PI / 2, 0, 0]}>
      {geo.map((x, i) => {
        const hot = highlight === parts[i].id, u = util?.[parts[i].id];
        const face = u !== undefined ? stressColor(u) : hot ? '#f2e27a' : FACE[i % FACE.length];
        const edge = u !== undefined ? stressColor(u) : hot ? '#d8c24a' : EDGE;
        return (
          <group key={parts[i].id}>
            <mesh geometry={x.face} castShadow receiveShadow><meshStandardMaterial color={face} roughness={0.85} side={THREE.DoubleSide} /></mesh>
            <mesh geometry={x.side} castShadow><meshStandardMaterial color={edge} roughness={0.9} side={THREE.DoubleSide} /></mesh>
            <lineSegments geometry={x.lines}><lineBasicMaterial color="#5b4a33" transparent opacity={0.35} /></lineSegments>
          </group>
        );
      })}
    </group>
  );
}

export function StoolView({parts, size, highlight = null, util}: {parts: PartView[]; size: {w: number; d: number; h: number}; highlight?: number | null; util?: Record<number, number>}) {
  const r = Math.max(size.w, size.d, size.h);
  const target: [number, number, number] = [0, size.h * 0.45, 0];
  return (
    <Canvas className="fp-canvas" shadows dpr={[1, 2]} camera={{position: [r * 2.1, r * 1.55, r * 2.5], fov: 30, near: 5, far: r * 30}}>
      <color attach="background" args={['#f6f5f1']} />
      <hemisphereLight args={['#ffffff', '#d9d4c7', 0.9]} />
      <directionalLight position={[r, r * 2, r * 0.8]} intensity={1.6} castShadow shadow-mapSize={[2048, 2048]} shadow-camera-left={-r} shadow-camera-right={r} shadow-camera-top={r} shadow-camera-bottom={-r} />
      <Stool parts={parts} highlight={highlight} util={util} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.5, 0]} receiveShadow>
        <circleGeometry args={[r * 1.4, 64]} />
        <meshStandardMaterial color="#ecebe5" roughness={1} />
      </mesh>
      <OrbitControls target={target} enableDamping={false} minDistance={r * 0.6} maxDistance={r * 5} />
    </Canvas>
  );
}
