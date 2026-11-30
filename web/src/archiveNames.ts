import { archivePhotoNames, type ArchiveRuns } from '../../shared/archive';
import { get } from './api';

/*
 * Names the archive keeps for obstacle photos, for the obstacle sheet of the live map. One request to
 * /api/archive/runs is shared by every sheet opened within a minute; a failure is not kept.
 */

const KEEP_MS = 60_000;
let loaded: { at: number; names: Promise<Map<string, string>> } | null = null;

export function archiveNameOf(photoId: string): Promise<string | null> {
  if (!loaded || Date.now() - loaded.at > KEEP_MS) {
    const names = get<ArchiveRuns>('/api/archive/runs').then((r) => archivePhotoNames(r.runs));
    names.catch(() => { if (loaded?.names === names) loaded = null; });
    loaded = { at: Date.now(), names };
  }
  return loaded.names.then((m) => m.get(photoId) ?? null);
}
