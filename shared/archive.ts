import { cleanAreaLabel, cleanDurationLabel } from './history.js';

/*
 * The optional archive: a separate service that keeps every run, with its map and obstacle photos,
 * after the robot has dropped them. The server reads it (LOCALROCK_ARCHIVE_URL) and hands the page
 * this checked form; the page never talks to the archive.
 */

export interface ArchivePhoto {
  id: string;
  /** The name stored for the object in the photo; null when it has none. */
  name: string | null;
}

export interface ArchiveRun {
  /** The archive's key for the run, as in "2026-03-14T083000Z". */
  run: string;
  /** Start of the run, in epoch milliseconds. */
  beginMs: number;
  minutes: number | null;
  areaM2: number | null;
  rooms: string[];
  /** Why the run ended, in the archive's words. */
  result: string | null;
  /** A whole-house clean. */
  fullClean: boolean;
  obstaclesAvoided: number | null;
  /** The fault text; null for a run without a fault. */
  error: string | null;
  photos: ArchivePhoto[];
  hasMap: boolean;
}

export interface ArchiveRuns {
  /** Newest first. */
  runs: ArchiveRun[];
  /** Entries the archive sent that could not be read, and were left out. */
  dropped: number;
}

export type ArchiveFilter = 'all' | 'whole' | 'fault';

export const ARCHIVE_FILTERS: Array<[ArchiveFilter, string]> = [['all', 'All'], ['whole', 'Whole house'], ['fault', 'With a fault']];

export function archiveRunMatches(run: ArchiveRun, filter: ArchiveFilter): boolean {
  return filter === 'whole' ? run.fullClean : filter === 'fault' ? run.error !== null : true;
}

/** Duration and area the way the robot's own history shows them; a dash where the archive has none. */
export function archiveDurationLabel(minutes: number | null): string {
  return minutes === null ? '—' : cleanDurationLabel(Math.round(minutes * 60));
}

export function archiveAreaLabel(areaM2: number | null): string {
  return areaM2 === null ? '—' : cleanAreaLabel(areaM2 * 1_000_000);
}

/**
 * The archive's name for each photo it lists, by photo id. The runs come newest first, so the newest
 * name of a photo wins; a photo without a name is left out.
 */
export function archivePhotoNames(runs: ArchiveRun[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const run of runs) {
    for (const photo of run.photos) {
      if (photo.name && !names.has(photo.id)) names.set(photo.id, photo.name);
    }
  }
  return names;
}
