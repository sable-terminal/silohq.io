// A point cloud in a media set as points to draw (D315): opened as the file is (the same checks and
// file_opened), read by utils/pointCloud.util.ts, thinned to a preview. A scan too large to open in
// one reply, or one Silo cannot read, says so; downloading it is always open to whoever may open it.

import { PREVIEW_POINTS } from '../../contracts/files/mediaPoints.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { AppError } from '../../utils/errors.util.ts';
import { PointCloudError, readPointCloud } from '../../utils/pointCloud.util.ts';
import { memberOf, type Context, type FilesDeps } from './deps.service.ts';
import { itemNotFound, liveItem, openMediaItem, reachable } from './media.service.ts';

export async function getMediaItemPoints(deps: FilesDeps, ctx: Context, mediaSetId: string, itemId: string) {
  const actor = await memberOf(deps, ctx);
  await reachable(deps, actor, mediaSetId);
  const live = await inTransaction(deps.databases.pool('control'), actor.request, (db) => liveItem(db, mediaSetId, itemId), { readOnly: true });
  if (live === undefined) throw itemNotFound();
  if (live.item.kind !== 'point_cloud') throw new AppError('validation', 'that item is not a point cloud', { code: 'files.not_a_point_cloud' });
  const opened = await openMediaItem(deps, ctx, mediaSetId, itemId, false);
  if (opened.kind !== 'content') {
    throw new AppError('bounds', 'the scan is too large to draw here; download it to open it in your own tools', { code: 'files.points_too_large' });
  }
  let cloud;
  try {
    cloud = await readPointCloud(Buffer.from(opened.content, 'base64'), live.file.name, { maxPoints: PREVIEW_POINTS });
  } catch (error) {
    if (error instanceof PointCloudError) throw new AppError('validation', `the scan could not be read: ${error.message}`, { code: 'files.points_unreadable', details: { reason: error.reason } });
    throw error;
  }
  const { min, max } = cloud.bounds;
  const centre: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const positions = new Float32Array(cloud.count * 3);
  for (let i = 0; i < cloud.count; i++) {
    for (let k = 0; k < 3; k++) positions[i * 3 + k] = cloud.positions[i * 3 + k]! - centre[k]!;
  }
  const intensity = cloud.intensity === null ? null : Uint8Array.from(cloud.intensity, (v) => Math.round(Math.max(0, Math.min(1, v)) * 255));
  return {
    format: cloud.format, total: cloud.total, shown: cloud.count, thinnedBy: cloud.thinnedBy, bounds: cloud.bounds, centre,
    positions: Buffer.from(positions.buffer).toString('base64'),
    colours: cloud.colors === null ? null : Buffer.from(cloud.colors).toString('base64'),
    intensity: intensity === null ? null : Buffer.from(intensity).toString('base64'),
  };
}
