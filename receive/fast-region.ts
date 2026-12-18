/** Experimental crop policy. Periodic full scans recover off-center codes. */
export interface CaptureRegion {
  x: number; y: number; width: number; height: number; full: boolean;
}

export function captureRegion(
  width: number, height: number, frame: number, msSinceValid: number,
): CaptureRegion {
  const full = { x: 0, y: 0, width, height, full: true };
  // During acquisition or signal loss, try both views.
  if (width < 1 || height < 1 || frame % 4 === 0 || (msSinceValid > 1000 && frame % 2 === 0)) return full;
  const side = Math.max(1, Math.floor(Math.min(width, height) * 0.82));
  return {
    x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2),
    width: side, height: side, full: false,
  };
}
