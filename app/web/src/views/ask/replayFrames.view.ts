// D422, a replay: an answer over time played as a picture that draws itself, period by period, from its own figures.
// What each moment of the replay shows, worked out from the answer and how far through it is. Pure, so the frames are
// tested without a canvas; the drawing and the recording are replay.view.tsx's.

/** One period of the answer: its label as shown and its figure. */
export interface ReplayPoint { label: string; value: number }

/** How long a replay runs: about two thirds of a second a period, never under six seconds nor over thirty. */
export function durationOf(points: number): number {
  return Math.min(30_000, Math.max(6_000, points * 650));
}

/**
 * What shows at `t` (0 to 1) of the replay: the periods fully drawn, how far the next has grown (0 to 1), and the
 * period the replay is at, with its figure. The last fifth holds the whole picture still.
 */
export function frameAt(points: readonly ReplayPoint[], t: number): { drawn: number; growing: number; at: ReplayPoint | undefined } {
  if (points.length === 0) return { drawn: 0, growing: 0, at: undefined };
  const moving = Math.min(1, Math.max(0, t) / 0.8);
  const exact = moving * points.length;
  const drawn = Math.min(points.length, Math.floor(exact));
  const growing = drawn >= points.length ? 0 : exact - drawn;
  const at = points[Math.min(points.length - 1, Math.max(0, drawn - (growing > 0 ? 0 : 1)))];
  return { drawn, growing, at };
}

/** The scale a replay's figures are drawn on: from zero (or the lowest, where it is below zero) to a round top. */
export function scaleOf(points: readonly ReplayPoint[]): { low: number; high: number } {
  const values = points.map((p) => p.value);
  const low = Math.min(0, ...values);
  const top = Math.max(0, ...values);
  if (top === low) return { low, high: low + 1 };
  const step = 10 ** Math.floor(Math.log10(top - low));
  return { low, high: Math.ceil(top / step) * step };
}
