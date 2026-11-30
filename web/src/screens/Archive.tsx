import { useEffect, useState, type ReactNode } from 'react';
import {
  ARCHIVE_FILTERS, archiveAreaLabel, archiveDurationLabel, archiveRunMatches,
  type ArchiveFilter, type ArchivePhoto, type ArchiveRun, type ArchiveRuns,
} from '../../../shared/archive';
import { ApiError, get, getBlob } from '../api';
import { Icon } from '../icons';
import { Empty, Modal, Panel, Segmented, Spinner } from '../ui';

/*
 * History from the optional archive service: every run it kept, with the run's map and the photos of
 * the objects the robot met. Shown only when the server has an archive (AppState.hasArchive); the
 * server fetches everything, so the page asks only /api/archive/...
 */

export type HistorySource = 'robot' | 'archive';

export const HISTORY_SOURCES: Array<[HistorySource, string]> = [['robot', 'Robot'], ['archive', 'Archive']];

const SOURCE_KEY = 'localrock.historySource';
/** Runs added to the list at a time, and photos shown before "Show all". */
const RUNS_PER_PAGE = 50;
const PHOTOS_AT_FIRST = 24;

/** Which history this browser showed last; the robot's own until Archive is picked. */
export function useHistorySource(): [HistorySource, (s: HistorySource) => void] {
  const [source, setSource] = useState<HistorySource>(() => {
    try { return localStorage.getItem(SOURCE_KEY) === 'archive' ? 'archive' : 'robot'; } catch { return 'robot'; }
  });
  return [source, (s) => {
    try { localStorage.setItem(SOURCE_KEY, s); } catch { /* not kept */ }
    setSource(s);
  }];
}

const started = (run: ArchiveRun) => new Date(run.beginMs).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ArchiveHistory({ switcher }: { switcher: ReactNode }) {
  const [data, setData] = useState<ArchiveRuns | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<ArchiveFilter>('all');
  const [shown, setShown] = useState(RUNS_PER_PAGE);
  const [open, setOpen] = useState<ArchiveRun | null>(null);
  const load = async () => {
    setLoading(true);
    try {
      setData(await get<ArchiveRuns>('/api/archive/runs'));
      setError(null);
    } catch (e) {
      // A list from before the failure would pass for the archive's current state.
      setData(null);
      setError((e as Error).message || 'The archive did not answer');
    }
    setLoading(false);
  };
  useEffect(() => { void load(); }, []);
  const runs = data?.runs ?? [];
  const matching = runs.filter((r) => archiveRunMatches(r, filter));
  const pick = (f: ArchiveFilter) => { setFilter(f); setShown(RUNS_PER_PAGE); };
  return (
    <div className="tab-page">
      <div className="tab-page-head">
        <h2 className="grow">History</h2>
        {switcher}
        <button type="button" className="btn secondary sm" disabled={loading} onClick={() => void load()}>{loading ? <span className="spinner" /> : <Icon name="refresh" />}Refresh</button>
      </div>
      {error !== null ? (
        <Empty icon="warning" title="The archive could not be read" text={error}>
          <button type="button" className="btn secondary" disabled={loading} onClick={() => void load()}>Try again</button>
        </Empty>
      ) : data === null ? <div className="empty"><Spinner big /></div> : (
        <>
          <div className="stat-tiles">
            <div className="stat-tile"><span className="stat-label">Runs</span><span className="stat-big">{runs.length}</span></div>
            <div className="stat-tile"><span className="stat-label">Whole house</span><span className="stat-big">{runs.filter((r) => r.fullClean).length}</span></div>
            <div className="stat-tile"><span className="stat-label">With a fault</span><span className="stat-big">{runs.filter((r) => r.error !== null).length}</span></div>
          </div>
          {data.dropped > 0 && (
            <span className="error-text small">{data.dropped === 1 ? '1 entry of the archive could not be read and is left out.' : `${data.dropped} entries of the archive could not be read and are left out.`}</span>
          )}
          <Segmented label="Runs shown" options={ARCHIVE_FILTERS} value={filter} onChange={pick} />
          {matching.length === 0 ? (
            <Empty icon="history" title={runs.length === 0 ? 'The archive has no runs yet' : 'No runs match'}
              text={runs.length === 0 ? 'Runs show up here once the archive has stored them.' : 'Pick All to see every run.'} />
          ) : (
            <Panel>
              <table className="table hover">
                <thead>
                  <tr><th>Started</th><th className="num">Duration</th><th className="num">Area</th><th>Rooms</th><th>Result</th></tr>
                </thead>
                <tbody>
                  {matching.slice(0, shown).map((r) => (
                    <tr key={r.run} className="clickable" tabIndex={0} onClick={() => setOpen(r)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(r); }}>
                      <td style={{ whiteSpace: 'nowrap' }}>{started(r)}</td>
                      <td className="num">{archiveDurationLabel(r.minutes)}</td>
                      <td className="num">{archiveAreaLabel(r.areaM2)}</td>
                      <td>{r.rooms.length > 0 ? r.rooms.join(', ') : <span className="muted">—</span>}</td>
                      <td>
                        <span className="row wrap" style={{ gap: 6 }}>
                          {r.result ?? <span className="muted">—</span>}
                          {r.error !== null && <span className="tag bad" title={r.error}><Icon name="warning" size={14} />Fault</span>}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}
          {matching.length > shown && (
            <div className="row between">
              <span className="muted small">Showing {shown} of {matching.length} runs</span>
              <button type="button" className="btn secondary sm" onClick={() => setShown(shown + RUNS_PER_PAGE)}>Show more</button>
            </div>
          )}
        </>
      )}
      {open && <ArchiveRunDialog run={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

type Loaded = { state: 'loading' } | { state: 'ok'; src: string } | { state: 'gone' } | { state: 'error'; message: string };

/** An image from the archive through the server. `gone` is the archive's own "not kept" (404); any other failure is an error. */
function useArchiveImage(path: string | null): Loaded {
  const [image, setImage] = useState<Loaded>({ state: path ? 'loading' : 'gone' });
  useEffect(() => {
    if (!path) { setImage({ state: 'gone' }); return; }
    let live = true;
    let src: string | null = null;
    setImage({ state: 'loading' });
    getBlob(path).then(
      (blob) => {
        if (!live) return;
        src = URL.createObjectURL(blob);
        setImage({ state: 'ok', src });
      },
      (e: Error) => {
        if (live) setImage(e instanceof ApiError && e.status === 404 ? { state: 'gone' } : { state: 'error', message: e.message || 'The archive did not answer' });
      },
    );
    return () => { live = false; if (src) URL.revokeObjectURL(src); };
  }, [path]);
  return image;
}

/** One run of the archive: its map, the summary, the fault if it had one, and the objects it met. */
function ArchiveRunDialog({ run, onClose }: { run: ArchiveRun; onClose: () => void }) {
  const map = useArchiveImage(run.hasMap ? `/api/archive/map/${run.run}.png` : null);
  const [all, setAll] = useState(false);
  const [big, setBig] = useState<{ src: string; title: string } | null>(null);
  const photos = all ? run.photos : run.photos.slice(0, PHOTOS_AT_FIRST);
  const facts = [archiveDurationLabel(run.minutes), archiveAreaLabel(run.areaM2)];
  if (run.obstaclesAvoided !== null) facts.push(`${run.obstaclesAvoided} obstacle${run.obstaclesAvoided === 1 ? '' : 's'} avoided`);
  return (
    <Modal title={started(run)} wide onClose={onClose} footer={<button type="button" className="btn secondary" onClick={onClose}>Close</button>}>
      <div className="col">
        <div className="run-map" style={{ height: 300, position: 'relative', borderRadius: 12, overflow: 'hidden' }}>
          {map.state === 'ok' ? <img src={map.src} alt="Map of this run" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
            : map.state === 'loading' ? <div className="empty"><Spinner big /></div>
              : map.state === 'gone' ? <div className="empty"><span className="muted">The archive has no map for this run.</span></div>
                : <div className="empty"><span className="error-text">{map.message}</span></div>}
        </div>
        <div className="col tight">
          <strong>{run.result ?? 'No result recorded'}</strong>
          <div className="row wrap" style={{ gap: 6 }}>
            {run.fullClean && <span className="tag">Whole house</span>}
            {run.rooms.map((name, i) => <span key={i} className="tag">{name}</span>)}
          </div>
          <span className="muted small">{facts.join(' · ')}</span>
        </div>
        {run.error !== null && (
          <div className="col tight">
            <strong>Fault</strong>
            <span className="row error-text"><Icon name="warning" size={18} /><span>{run.error}</span></span>
          </div>
        )}
        <div className="col tight">
          <strong>Objects</strong>
          {run.photos.length === 0 ? <span className="muted small">The archive has no photos for this run.</span> : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))', gap: 10 }}>
              {photos.map((p) => <PhotoTile key={p.id} photo={p} onOpen={(src) => setBig({ src, title: p.name ?? 'Photo' })} />)}
            </div>
          )}
          {run.photos.length > photos.length && (
            <div><button type="button" className="btn secondary sm" onClick={() => setAll(true)}>Show all {run.photos.length} photos</button></div>
          )}
        </div>
      </div>
      {big && (
        <Modal title={big.title} onClose={() => setBig(null)} footer={<button type="button" className="btn secondary" onClick={() => setBig(null)}>Close</button>}>
          <img src={big.src} alt={big.title} style={{ width: '100%', borderRadius: 8 }} />
        </Modal>
      )}
    </Modal>
  );
}

/** A photo with its name under it. A photo the archive no longer has gets a plain tile, not an error. */
function PhotoTile({ photo, onOpen }: { photo: ArchivePhoto; onOpen: (src: string) => void }) {
  const image = useArchiveImage(`/api/archive/photo/${photo.id}`);
  const label = photo.name ?? 'no name';
  return (
    <figure className="col tight" style={{ margin: 0, minWidth: 0 }}>
      <div className="row" style={{ aspectRatio: '4 / 3', justifyContent: 'center', borderRadius: 8, overflow: 'hidden', background: 'var(--surface-high)', textAlign: 'center' }}>
        {image.state === 'ok' ? <img src={image.src} alt={label} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', cursor: 'zoom-in' }} onClick={() => onOpen(image.src)} />
          : image.state === 'loading' ? <Spinner />
            : image.state === 'gone' ? <span className="muted small">photo not kept</span>
              : <span className="error-text small" title={image.message}>photo not loaded</span>}
      </div>
      <figcaption className={photo.name === null ? 'muted small' : 'small'} style={{ overflowWrap: 'anywhere' }}>{label}</figcaption>
    </figure>
  );
}
