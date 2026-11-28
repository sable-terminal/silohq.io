// Spatial filters (D310): within a distance of a point, inside a shape, intersecting a shape, and
// meeting a bounding box, as a plan's filters carry them. Their operands are checked here once,
// for the planner, the pushdown and the engine alike; the engine's own test of a value is here
// too, so a source that cannot compute one is filtered in Silo with the same meaning:
// - within_distance: [lon, lat, metres], distance on the WGS84 ellipsoid to the nearest part.
// - within: a shape (GeoJSON text) the value lies wholly inside.
// - intersects: a geometry (GeoJSON text) the value shares any point with.
// - in_bbox: [west, south, east, north] in degrees, the value meeting the box.
// A value that is not a place matches none of them.

import { bboxOf, inBBox, intersects, readGeometry, toGeometry, withinDistance, within, type BBox, type Geometry, type Position } from './geometry.util.ts';

export const SPATIAL_OPS = ['within_distance', 'within', 'intersects', 'in_bbox'] as const;
export type SpatialOp = (typeof SPATIAL_OPS)[number];
export const isSpatialOp = (op: string): op is SpatialOp => (SPATIAL_OPS as readonly string[]).includes(op);
/** A spatial operator's operand is a list of numbers (distance, box) or a geometry's GeoJSON text (within, intersects). */
export const takesList = (op: SpatialOp): boolean => op === 'within_distance' || op === 'in_bbox';

export type SpatialOperand =
  | { op: 'within_distance'; point: Position; metres: number }
  | { op: 'in_bbox'; box: BBox }
  | { op: 'within' | 'intersects'; geometry: Geometry };

/** The operand checked, or why it is not one. */
export function spatialOperand(op: SpatialOp, value: unknown): SpatialOperand | string {
  const numbers = Array.isArray(value) && value.every((v) => typeof v === 'number' && Number.isFinite(v)) ? value as number[] : undefined;
  switch (op) {
    case 'within_distance': {
      if (numbers?.length !== 3) return 'within a distance takes [longitude, latitude, metres]';
      const [lon, lat, metres] = numbers as [number, number, number];
      if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return 'the point is outside longitude -180 to 180 and latitude -90 to 90';
      if (metres < 0 || metres > 20_100_000) return 'the distance is between 0 metres and half the Earth round';
      return { op, point: [lon, lat], metres };
    }
    case 'in_bbox': {
      if (numbers?.length !== 4) return 'a box is [west, south, east, north] in degrees';
      const [w, s, e, n] = numbers as BBox;
      if (s > n || w < -180 || e > 180 || s < -90 || n > 90) return 'a box runs west to east and south to north within the world';
      return { op, box: [w, s, e, n] };
    }
    case 'within':
    case 'intersects': {
      if (typeof value !== 'string') return `${op === 'within' ? 'inside' : 'intersecting'} takes a shape as GeoJSON`;
      try {
        const geometry = readGeometry(value);
        if (op === 'within' && !['Polygon', 'MultiPolygon'].includes(geometry.type)) return 'inside takes a polygon or multipolygon';
        return { op, geometry };
      } catch (error) {
        return `the shape is not readable: ${(error as Error).message}`;
      }
    }
  }
}

/** Whether a value (a geometry in any form Silo reads) meets a spatial filter; a value that is not a place does not. */
export function spatialMatch(value: unknown, operand: SpatialOperand): boolean {
  if (value === null || value === undefined) return false;
  let g: Geometry;
  try { g = toGeometry(value); } catch { return false; }
  switch (operand.op) {
    case 'within_distance': return withinDistance(g, operand.point, operand.metres);
    case 'in_bbox': return inBBox(g, operand.box);
    case 'within': return within(g, operand.geometry);
    case 'intersects': return intersects(g, operand.geometry);
  }
}

/** A box as a polygon whose outer ring runs anticlockwise (the left-hand rule geography types expect). */
export function boxPolygon([w, s, e, n]: BBox): Geometry {
  return { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
}

export { bboxOf };
