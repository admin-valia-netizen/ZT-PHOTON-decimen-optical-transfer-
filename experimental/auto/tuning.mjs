// Optical calibration V1. The wire protocol used for actual files is unchanged.
export const PROFILES = Object.freeze([
  { bytes: 1465, fps: 24 }, { bytes: 1000, fps: 24 },
  { bytes: 1465, fps: 20 }, { bytes: 1465, fps: 30 },
  { bytes: 1000, fps: 30 }, { bytes: 1850, fps: 20 },
  { bytes: 1850, fps: 24 }
]);
export const SLOT_MS = 7000;
export const WARMUP_MS = 1000;
export const HEADER = 15;
const MAGIC = [90, 84, 67, 49];
export function probe(session, index, elapsed, seq) {
  const p = PROFILES[index];
  if (!p) throw new RangeError("Perfil inválido");
  const b = new Uint8Array(p.bytes);
  b.set(MAGIC);
  const v = new DataView(b.buffer);
  v.setUint32(4, session); v.setUint8(8, index);
  v.setUint16(9, Math.min(65535, Math.max(0, elapsed)));
  v.setUint32(11, seq);
  // Deterministic changing payload makes the probe as dense as a real frame.
  let x = (seq ^ session ^ 0x9e3779b9) >>> 0;
  for (let i = HEADER; i < b.length; i++) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5; b[i] = x & 255;
  }
  return b;
}
export function parseProbe(b) {
  if (!(b instanceof Uint8Array) || b.length < HEADER ||
      MAGIC.some((m, i) => b[i] !== m)) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const index = v.getUint8(8);
  if (!PROFILES[index] || b.length !== PROFILES[index].bytes) return null;
  return { session: v.getUint32(4), index, elapsed: v.getUint16(9), seq: v.getUint32(11) };
}
export function createScores() {
  return PROFILES.map(() => ({ seen: new Set(), first: Infinity, last: -1 }));
}
export function record(scores, p) {
  if (!p || !scores[p.index] || p.elapsed < WARMUP_MS || p.elapsed >= SLOT_MS) return;
  const s = scores[p.index];
  s.first = Math.min(s.first, p.elapsed); s.last = Math.max(s.last, p.elapsed);
  s.seen.add(p.seq);
}
export function rank(scores) {
  // Require observations near both ends of the measurement window.
  return scores.map((s, index) => ({
    index, frames: s.seen.size,
    eligible: s.seen.size >= 4 && s.first <= 2600 && s.last >= 5500,
    bps: s.seen.size * (PROFILES[index].bytes - 20) / ((SLOT_MS - WARMUP_MS) / 1000)
  })).sort((a,b) => Number(b.eligible)-Number(a.eligible) || b.bps-a.bps);
}
export function feedback(session, index) {
  if (!PROFILES[index]) throw new RangeError("Perfil inválido");
  return "ZTFEED1:" + (session >>> 0) + ":" + index;
}
export function parseFeedback(s, session) {
  const m = /^ZTFEED1:([0-9]{1,10}):([0-9]{1,2})$/.exec(s);
  if (!m || Number(m[1]) !== (session >>> 0) || !PROFILES[Number(m[2])]) return null;
  return Number(m[2]);
}
export function endMarker(session) { return "ZTEND1:" + (session >>> 0); }
export function parseEnd(s) {
  const m = /^ZTEND1:([0-9]{1,10})$/.exec(s);
  return m && Number(m[1]) <= 0xffffffff ? Number(m[1]) : null;
}

