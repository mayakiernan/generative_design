/**
 * Small dense linear algebra for the strength model: symmetric systems of a few dozen unknowns (six per plate).
 * Matrices are row-major Float64Arrays with an explicit size.
 */

export interface Mat {n: number; a: Float64Array}

export const zeros = (n: number): Mat => ({n, a: new Float64Array(n * n)});
export const at = (m: Mat, i: number, j: number) => m.a[i * m.n + j];
export const addTo = (m: Mat, i: number, j: number, v: number) => { m.a[i * m.n + j] += v; };

/**
 * Solve A x = b for symmetric positive definite A by Cholesky. Returns null when a pivot falls below
 * relTol × the largest diagonal entry (the system is singular: something can move freely).
 */
export function solveSPD(A: Mat, b: Float64Array, relTol = 1e-11): Float64Array | null {
  const n = A.n, L = new Float64Array(n * n);
  let dmax = 0;
  for (let i = 0; i < n; i++) dmax = Math.max(dmax, Math.abs(A.a[i * n + i]));
  if (dmax === 0) return null;
  for (let j = 0; j < n; j++) {
    let s = A.a[j * n + j];
    for (let k = 0; k < j; k++) s -= L[j * n + k] * L[j * n + k];
    if (s <= relTol * dmax) return null;
    const d = Math.sqrt(s);
    L[j * n + j] = d;
    for (let i = j + 1; i < n; i++) {
      let t = A.a[i * n + j];
      for (let k = 0; k < j; k++) t -= L[i * n + k] * L[j * n + k];
      L[i * n + j] = t / d;
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k]; y[i] = s / L[i * n + i]; }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k]; x[i] = s / L[i * n + i]; }
  return x;
}

/** Eigen-decomposition of a symmetric matrix by cyclic Jacobi rotations. Vectors are the columns of `vectors`. */
export function eigenSym(A: Mat, sweeps = 60): {values: Float64Array; vectors: Mat} {
  const n = A.n, a = Float64Array.from(A.a), v = new Float64Array(n * n);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  for (let sweep = 0; sweep < sweeps; sweep++) {
    let off = 0, diag = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = a[i * n + j] ** 2; if (i === j) diag += x; else off += x; }
    if (off <= 1e-24 * Math.max(diag, 1e-300)) break;
    for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
      const apq = a[p * n + q];
      if (Math.abs(apq) < 1e-300) continue;
      const app = a[p * n + p], aqq = a[q * n + q];
      const theta = (aqq - app) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) {
        const akp = a[k * n + p], akq = a[k * n + q];
        a[k * n + p] = c * akp - s * akq; a[k * n + q] = s * akp + c * akq;
      }
      for (let k = 0; k < n; k++) {
        const apk = a[p * n + k], aqk = a[q * n + k];
        a[p * n + k] = c * apk - s * aqk; a[q * n + k] = s * apk + c * aqk;
      }
      for (let k = 0; k < n; k++) {
        const vkp = v[k * n + p], vkq = v[k * n + q];
        v[k * n + p] = c * vkp - s * vkq; v[k * n + q] = s * vkp + c * vkq;
      }
    }
  }
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) values[i] = a[i * n + i];
  return {values, vectors: {n, a: v}};
}

/** Unit vectors spanning the null space of a symmetric positive semidefinite matrix (eigenvalues ≤ relTol × max). */
export function nullSpaceSym(A: Mat, relTol = 1e-9): Float64Array[] {
  const {values, vectors} = eigenSym(A), n = A.n;
  const max = Math.max(...Array.from(values).map(Math.abs), 1e-300);
  const out: Float64Array[] = [];
  for (let k = 0; k < n; k++) if (Math.abs(values[k]) <= relTol * max) {
    const col = new Float64Array(n);
    for (let i = 0; i < n; i++) col[i] = vectors.a[i * n + k];
    out.push(col);
  }
  return out;
}

export const dot = (a: Float64Array, b: Float64Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
