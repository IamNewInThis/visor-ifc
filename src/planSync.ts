export interface Point2D {
  u: number;
  v: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface PlanCalibration {
  p1_2d: Point2D;
  p2_2d: Point2D;
  p1_3d: Point3D;
  p2_3d: Point3D;
  /** Relación ancho/alto de la hoja PDF para mantener escala isotrópica en (u, v). */
  aspectRatio?: number;
  /** Altura del piso del nivel en el modelo (base del nivel). */
  levelY?: number;
  eyeOffsetY?: number;
  /** Error estimado de verificación con un tercer punto, en metros. */
  precisionM?: number;
}

interface Similarity {
  // Mapeo (x, z) -> (u * aspect, v) en espacio isotrópico
  a: number;
  b: number;
  tx: number;
  tv: number;
  det: number;
  aspect: number;
  baseY: number;
}

function solveSimilarity(cal: PlanCalibration): Similarity | null {
  const aspect = cal.aspectRatio && cal.aspectRatio > 0 ? cal.aspectRatio : 1;
  const dx = cal.p2_3d.x - cal.p1_3d.x;
  const dz = cal.p2_3d.z - cal.p1_3d.z;
  const du = (cal.p2_2d.u - cal.p1_2d.u) * aspect;
  const dv = cal.p2_2d.v - cal.p1_2d.v;

  const denom = dx * dx + dz * dz;
  if (denom < 1e-6 || du * du + dv * dv < 1e-8) return null;

  // Similitud directa en plano horizontal (X, Z) -> (u * aspect, v)
  const a = (dx * du + dz * dv) / denom;
  const b = (dx * dv - dz * du) / denom;
  const tx = cal.p1_2d.u * aspect - (a * cal.p1_3d.x - b * cal.p1_3d.z);
  const tv = cal.p1_2d.v - (b * cal.p1_3d.x + a * cal.p1_3d.z);
  const det = a * a + b * b;
  if (det < 1e-12) return null;

  const baseY = cal.levelY ?? (cal.p1_3d.y + cal.p2_3d.y) / 2;
  return { a, b, tx, tv, det, aspect, baseY };
}

export function isValidCalibration(cal: PlanCalibration | null | undefined): cal is PlanCalibration {
  if (!cal) return false;
  return solveSimilarity(cal) !== null;
}

export function worldToPlan(
  cal: PlanCalibration,
  pos: Point3D,
  dir: Point3D,
): { u: number; v: number; angleRad: number } | null {
  const s = solveSimilarity(cal);
  if (!s) return null;

  const u = (s.a * pos.x - s.b * pos.z + s.tx) / s.aspect;
  const v = s.b * pos.x + s.a * pos.z + s.tv;

  // Dirección proyectada en espacio isotrópico (mismo ángulo que en píxeles de pantalla)
  const du = s.a * dir.x - s.b * dir.z;
  const dv = s.b * dir.x + s.a * dir.z;
  const angleRad = Math.atan2(dv, du);

  return { u, v, angleRad };
}

export function planToWorld(cal: PlanCalibration, u: number, v: number): Point3D | null {
  const s = solveSimilarity(cal);
  if (!s) return null;

  const ru = u * s.aspect - s.tx;
  const rv = v - s.tv;
  const x = (s.a * ru + s.b * rv) / s.det;
  const z = (-s.b * ru + s.a * rv) / s.det;
  const y = s.baseY + (cal.eyeOffsetY ?? 1.65);

  return { x, y, z };
}

/** Distancia horizontal (metros) entre el punto 3D medido y el punto del plano transformado. */
export function planPointErrorMeters(cal: PlanCalibration, uv: Point2D, measured3d: Point3D): number | null {
  const predicted = planToWorld(cal, uv.u, uv.v);
  if (!predicted) return null;
  return Math.hypot(predicted.x - measured3d.x, predicted.z - measured3d.z);
}

export function precisionLabel(meters: number): string {
  if (meters <= 0.05) return 'excelente';
  if (meters <= 0.15) return 'buena';
  return 'revisar: calibra con puntos más separados';
}
