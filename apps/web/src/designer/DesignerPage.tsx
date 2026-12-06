import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AppWindow,
  ArrowLeft,
  Copy,
  DoorOpen,
  Expand,
  Footprints,
  LayoutGrid,
  Maximize,
  MousePointer2,
  PanelLeft,
  Redo2,
  Ruler,
  Save,
  Scan,
  Send,
  Sofa,
  Spline,
  Square,
  Tags,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import './designer.css';
import { VIEW_ONLY_QUERY, lived, usedRooms } from './guards';
import type { Mode } from './materials';
import { Symbol2D, type Look } from './symbols';
import { ErrorState, LoadingState, useAsync } from '../finance/shared';
import { opsApi, request, unwrap, type ApiResponse } from '../ops/opsApi';
import { ResidentAvatar } from '../components/ResidentAvatar';
import { opsLinks } from '../ops/opsRoute';
import { Canvas2D, type Tool } from './Canvas2D';
import type { Camera } from './View3D';
import {
  BED_KINDS,
  KINDS,
  STATE_STYLE,
  attachToWall,
  bedState,
  commit,
  duplicateItems,
  emptyLayout,
  floorArea,
  fromUnit,
  newId,
  redo,
  removeItems,
  startHistory,
  toUnit,
  undo,
  updateItems,
  type BedRecord,
  type History,
  type Item,
  type Kind,
  type Layout,
  type Unit,
} from './model';

// The 3D engine is downloaded only when the 3D view is first opened.
const View3D = lazy(() => import('./View3D'));

interface FloorData {
  draft: Layout | null;
  version: number;
  published: Layout | null;
  publishedAt: string | null;
  rooms: Array<{ id: string; label: string }>;
  beds: BedRecord[];
}

const REASONS: Record<string, string> = {
  STALE_VERSION: 'Someone else saved this floor. Copy anything you need, then reload the page.',
  ROOM_LINKED_TWICE: 'One Nook room is linked to two drawn rooms. Unlink one of them.',
  BED_LINKED_TWICE: 'One bed record is linked to two drawn beds. Unlink one of them.',
  BED_NOT_ON_THIS_FLOOR: 'A drawn bed is linked to a bed that is not on this floor.',
  ROOM_NOT_ON_THIS_FLOOR: 'A drawn room is linked to a room that is not on this floor.',
  INVALID_LAYOUT: 'Part of the drawing has a value that is out of range.',
};
const describe = (error: unknown) => {
  const e = error as { code?: string; message?: string };
  return (e.code && REASONS[e.code]) || e.message || 'Something went wrong.';
};

const layoutPath = (propertyId: string, floorId: string) =>
  `/properties/${propertyId}/floors/${floorId}/layout`;
const load = (propertyId: string, floorId: string) =>
  request<ApiResponse<FloorData>>('GET', layoutPath(propertyId, floorId)).then(unwrap);

// Moving to another screen inside Nook (menu, Back, browser Back) is asked about too. This listener is added
// when the app loads, before its own screen-changing listeners, so a refusal stops them.
let unsaved = () => false;
if (typeof window !== 'undefined')
  window.addEventListener(
    'hashchange',
    (e) => {
      if (window.location.hash === '#designer' || !unsaved()) return;
      if (window.confirm('Unsaved changes on this floor will be lost. Leave?')) return;
      e.stopImmediatePropagation();
      // A new entry on top of where the browser went, so the next Back leaves (and asks) again.
      window.history.pushState(null, '', '#designer');
    },
    true,
  );

export function DesignerPage() {
  const properties = useAsync(() => opsApi.inventory.properties.list(), []);
  const [propertyId, setPropertyId] = useState('');
  const [floorId, setFloorId] = useState('');
  const dirty = useRef(false);
  const active = properties.data?.filter((p) => !p.archivedAt) ?? [];
  const property = propertyId || active[0]?.id || '';
  const floors = useAsync(
    () => (property ? opsApi.inventory.floors.list(property) : Promise.resolve([])),
    [property],
  );
  const floor = floors.data?.some((f) => f.id === floorId) ? floorId : floors.data?.[0]?.id || '';
  const data = useAsync(
    () => (property && floor ? load(property, floor) : Promise.resolve(null)),
    [property, floor],
  );

  const leave = () =>
    !dirty.current || window.confirm('Unsaved changes on this floor will be lost. Continue?');

  const pickers = (
    <>
      <label>
        Property
        <select
          value={property}
          onChange={(e) => {
            if (!leave()) return;
            setPropertyId(e.target.value);
            setFloorId('');
          }}
        >
          {active.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Floor
        <select
          value={floor}
          onChange={(e) => {
            if (leave()) setFloorId(e.target.value);
          }}
        >
          {floors.data?.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
    </>
  );

  if (properties.error)
    return <ErrorState message={properties.error} onRetry={properties.reload} />;
  if (properties.loading) return <LoadingState label="Loading properties…" />;
  if (!property || (floors.data && !floors.data.length))
    return (
      <p role="status">
        Add a property and at least one floor first, under{' '}
        <a href={opsLinks.properties}>Properties</a>.
      </p>
    );
  if (data.error) return <ErrorState message={data.error} onRetry={data.reload} />;
  if (!data.data) return <LoadingState label="Loading the floor…" />;
  return (
    <Editor
      key={`${property}/${floor}`}
      propertyId={property}
      floorId={floor}
      otherFloors={floors.data?.filter((f) => f.id !== floor) ?? []}
      data={data.data}
      pickers={pickers}
      dirtyRef={dirty}
    />
  );
}

class Boundary extends Component<
  { onError: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onError();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Editor({
  propertyId,
  floorId,
  otherFloors,
  data,
  pickers,
  dirtyRef,
}: {
  propertyId: string;
  floorId: string;
  otherFloors: Array<{ id: string; label: string }>;
  data: FloorData;
  pickers: ReactNode;
  dirtyRef: { current: boolean };
}) {
  const [history, setHistory] = useState<History>(() => startHistory(data.draft ?? emptyLayout()));
  const [saved, setSaved] = useState<Layout>(history.present);
  const [version, setVersion] = useState(data.version);
  const [published, setPublished] = useState(data.published);
  const [view, setView] = useState<'2d' | '3d'>('2d');
  const [camera, setCamera] = useState<Camera>('isometric');
  const [cutaway, setCutaway] = useState(true);
  const [mode, setMode] = useState<Mode>('architectural');
  const [blueprint, setBlueprint] = useState(false);
  const [dimensions, setDimensions] = useState(true);
  const [labels, setLabels] = useState(true);
  const [library, setLibrary] = useState(true);
  const [navigation, setNavigation] = useState(false);
  const [fit, setFit] = useState(0);
  const [tool, setTool] = useState<Tool>('select');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [unit, setUnit] = useState<Unit>('m');
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const [showPublished, setShowPublished] = useState(false);
  const [records, setRecords] = useState(data.beds);
  const [compact, setCompact] = useState(() => window.matchMedia(VIEW_ONLY_QUERY).matches);
  const saving = useRef(false);
  const draft = history.present;
  const dirty = draft !== saved;
  dirtyRef.current = dirty;
  // Published and view-only screens never change anything.
  const readOnly = compact || showPublished;
  const layout = showPublished && published ? published : draft;
  const beds = useMemo(() => new Map(records.map((b) => [b.id, b])), [records]);
  const change = (next: Layout) => {
    if (!readOnly) setHistory((h) => commit(h, next));
  };

  useEffect(() => {
    const media = window.matchMedia(VIEW_ONLY_QUERY);
    const update = () => setCompact(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  // Occupancy is re-read when the user comes back to the window; the drawing is left as it is.
  useEffect(() => {
    const refresh = () =>
      void load(propertyId, floorId)
        .then((next) => setRecords(next.beds))
        .catch(() => undefined);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [propertyId, floorId]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    unsaved = () => dirtyRef.current;
    return () => {
      unsaved = () => false;
      window.removeEventListener('beforeunload', warn);
      dirtyRef.current = false;
    };
  }, [dirtyRef]);

  async function save(): Promise<number | null> {
    // One save at a time: a second one with the same version would look like someone else's change.
    if (saving.current || readOnly) return null;
    if (!dirty && version > 0) return version;
    saving.current = true;
    setBusy(true);
    setMessage('');
    const snapshot = draft;
    try {
      const result = await request<ApiResponse<{ version: number }>>(
        'PUT',
        layoutPath(propertyId, floorId),
        { layout: snapshot, version },
      ).then(unwrap);
      setVersion(result.version);
      setSaved(snapshot);
      setMessage('Draft saved.');
      return result.version;
    } catch (error) {
      setMessage(describe(error));
      return null;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function publish() {
    const snapshot = draft;
    const current = dirty || version === 0 ? await save() : version;
    if (current === null) return;
    setBusy(true);
    try {
      await request('POST', `${layoutPath(propertyId, floorId)}/publish`, { version: current });
      setPublished(snapshot);
      setMessage('Layout published. Rooms, beds and bookings were not changed.');
    } catch (error) {
      setMessage(describe(error));
    } finally {
      setBusy(false);
    }
  }

  async function copyFloor(sourceId: string) {
    if (!sourceId) return;
    if (
      layout.items.length &&
      !window.confirm('Replace this floor’s drawing? Undo brings it back.')
    )
      return;
    try {
      const source = (await load(propertyId, sourceId)).draft;
      if (!source) return setMessage('That floor has no saved drawing yet.');
      // New identities, and no links: records belong to the floor they were drawn on.
      change({
        ...source,
        items: source.items.map((original) => {
          const item: Item = { ...original, id: newId() };
          delete item.roomId;
          delete item.bedId;
          delete item.upperBedId;
          return item;
        }),
      });
      setSelected(new Set());
    } catch (error) {
      setMessage(describe(error));
    }
  }

  const remove = () => {
    if (!selected.size || readOnly) return;
    const inUse = lived(layout, selected, beds).length;
    if (
      inUse &&
      !window.confirm(
        `${inUse} drawn bed(s) here are occupied or reserved. Remove from the drawing? The bed, booking and resident records are not changed.`,
      )
    )
      return;
    change(removeItems(layout, selected));
    setSelected(new Set());
  };
  const duplicate = () => {
    if (!selected.size || readOnly) return;
    const copy = duplicateItems(layout, selected);
    change(copy.layout);
    setSelected(copy.ids);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      const key = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      const act = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (key === 'escape') return act(() => (setTool('select'), setSelected(new Set())));
      // Nothing is edited while viewing or walking.
      if (readOnly || (camera === 'walk' && view === '3d')) {
        if (mod && key === 's') return act(() => void save());
        if (!mod && key === 'f' && camera !== 'walk') setFit((n) => n + 1);
        return;
      }
      if (mod && key === 'z') return act(() => setHistory(e.shiftKey ? redo : undo));
      if (mod && key === 'y') return act(() => setHistory(redo));
      if (mod && key === 's') return act(() => void save());
      if (mod && key === 'd') return act(duplicate);
      if (mod && key === 'a') return act(() => setSelected(new Set(layout.items.map((i) => i.id))));
      if (mod) return;
      if (key === 'delete' || key === 'backspace') return act(remove);
      if (key === 'v') return setTool('select');
      if (key === 'f') return setFit((n) => n + 1);
      if (key === 'w' && view === '2d') return setTool('wall');
      if (key === 'r' && selected.size)
        return act(() =>
          change(
            updateItems(layout, selected, (i) => ({ ...i, rotation: (i.rotation + 90) % 360 })),
          ),
        );
      const step = e.shiftKey ? 1 : 0.1;
      const nudge = {
        arrowleft: [-step, 0],
        arrowright: [step, 0],
        arrowup: [0, -step],
        arrowdown: [0, step],
      }[key];
      if (nudge && selected.size)
        act(() =>
          change(
            updateItems(layout, selected, (i) => ({
              ...i,
              x: i.x + nudge[0]!,
              y: i.y + nudge[1]!,
            })),
          ),
        );
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const walking = view === '3d' && camera === 'walk';
  const open3d = () => {
    setMessage('');
    setTool('select');
    setView('3d');
  };
  // Room names would get in the way of walking: they start hidden and can be asked for.
  const setCameraMode = (next: Camera) => {
    setCamera(next);
    setLabels(next !== 'walk');
    if (next === 'walk') setSelected(new Set());
  };
  const look: Look = blueprint && view === '2d' ? 'blueprint' : mode;

  const drawnBeds = layout.items.filter((i) => BED_KINDS.includes(i.kind));
  const bedCount = records.length;
  const occupied = records.filter((b) => b.state === 'OCCUPIED').length;
  const available = records.filter((b) => b.state === 'AVAILABLE').length;
  const unpublished = JSON.stringify(draft) !== JSON.stringify(published);

  return (
    <div className={`hd ${navigation ? 'hd--nav' : ''} ${walking ? 'hd--walk' : ''}`} ref={root}>
      <div className="hd-top" role="toolbar" aria-label="Designer">
        <IconButton
          icon={ArrowLeft}
          label="Back to Nook"
          onClick={() => (window.location.hash = '#overview')}
        />
        <IconButton
          icon={PanelLeft}
          label={navigation ? 'Hide Nook menu' : 'Show Nook menu'}
          pressed={navigation}
          onClick={() => setNavigation((v) => !v)}
        />
        <strong className="hd-title">Studio</strong>
        <div className="hd-pickers">{pickers}</div>
        <span className="hd-spacer" />
        <div className="hd-segment" role="group" aria-label="View">
          <button type="button" aria-pressed={view === '2d'} onClick={() => setView('2d')}>
            2D
          </button>
          <button type="button" aria-pressed={view === '3d'} onClick={open3d}>
            3D
          </button>
        </div>
        <div className="hd-segment" role="group" aria-label="Look">
          {(['architectural', 'realistic', 'occupancy'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m[0]!.toUpperCase() + m.slice(1)}
            </button>
          ))}
        </div>
        <div className="hd-segment" role="group" aria-label="Version">
          <button
            type="button"
            aria-pressed={!showPublished}
            onClick={() => setShowPublished(false)}
          >
            Draft
          </button>
          <button
            type="button"
            aria-pressed={showPublished}
            disabled={!published}
            onClick={() => {
              setShowPublished(true);
              setTool('select');
              setSelected(new Set());
            }}
          >
            Published
          </button>
        </div>
        <span className="hd-spacer" />
        <IconButton
          icon={Undo2}
          label="Undo (⌘Z)"
          disabled={readOnly || !history.past.length}
          onClick={() => setHistory(undo)}
        />
        <IconButton
          icon={Redo2}
          label="Redo (⇧⌘Z)"
          disabled={readOnly || !history.future.length}
          onClick={() => setHistory(redo)}
        />
        <button
          type="button"
          className="hd-action"
          disabled={readOnly || busy || !dirty}
          onClick={() => void save()}
        >
          <Save size={16} aria-hidden="true" /> Save draft
        </button>
        <button
          type="button"
          className="hd-action hd-primary"
          disabled={readOnly || busy || (!dirty && !unpublished)}
          onClick={() => void publish()}
        >
          <Send size={16} aria-hidden="true" /> Publish
        </button>
        <IconButton
          icon={Maximize}
          label="Fullscreen"
          onClick={() =>
            document.fullscreenElement
              ? void document.exitFullscreen()
              : void root.current?.requestFullscreen?.()
          }
        />
      </div>

      {readOnly ? (
        <p className="hd-readonly" role="status">
          {showPublished
            ? 'Published layout. Switch to Draft to edit.'
            : 'View only on this device. Edit on a laptop or desktop.'}
        </p>
      ) : null}

      <div className="hd-rail" role="toolbar" aria-label="Tools" hidden={readOnly}>
        {RAIL.map(([t, icon, text]) => (
          <IconButton
            key={t}
            icon={icon}
            label={text}
            pressed={tool === t}
            disabled={view === '3d' && t !== 'select'}
            onClick={() => setTool(t)}
          />
        ))}
        <IconButton
          icon={Sofa}
          label="Object library"
          pressed={library}
          onClick={() => setLibrary((v) => !v)}
        />
      </div>

      {library && view === '2d' && !readOnly ? (
        <div className="hd-library" aria-label="Object library">
          {LIBRARY.map(([group, kinds]) => (
            <section key={group}>
              <h3>{group}</h3>
              <div className="hd-thumbs">
                {kinds.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={tool === kind}
                    onClick={() => setTool(tool === kind ? 'select' : kind)}
                  >
                    <Thumbnail kind={kind} />
                    {KINDS[kind].label}
                  </button>
                ))}
              </div>
            </section>
          ))}
          {otherFloors.length ? (
            <label>
              Copy another floor
              <select value="" onChange={(e) => void copyFloor(e.target.value)}>
                <option value="">Choose…</option>
                {otherFloors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}

      <div className="hd-stage">
        {view === '2d' ? (
          <Canvas2D
            layout={layout}
            beds={beds}
            tool={tool}
            readOnly={readOnly}
            selected={selected}
            unit={unit}
            look={look}
            dimensions={dimensions}
            zoom={zoom}
            fit={fit}
            onZoom={setZoom}
            onSelect={setSelected}
            onChange={change}
          />
        ) : (
          <Boundary
            onError={() => {
              setView('2d');
              setMessage('The 3D view could not be loaded. The 2D editor works normally.');
            }}
          >
            <Suspense fallback={<LoadingState label="Loading 3D…" />}>
              <View3D
                layout={layout}
                beds={beds}
                selected={selected}
                camera={camera}
                mode={mode}
                cutaway={cutaway}
                labels={labels}
                fit={fit}
                onSelect={setSelected}
                onExitWalk={() => setCameraMode('isometric')}
                onUnavailable={(reason) => {
                  setView('2d');
                  setMessage(reason);
                }}
              />
            </Suspense>
          </Boundary>
        )}

        {mode === 'occupancy' && !walking ? (
          <ul className="hd-float hd-key" aria-label="Occupancy colours">
            {Object.values(STATE_STYLE).map((state) => (
              <li key={state.label}>
                <svg width="10" height="10" aria-hidden="true">
                  <circle cx="5" cy="5" r="5" fill={state.color} />
                </svg>
                {state.label}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="hd-float hd-controls" role="toolbar" aria-label="View controls">
          {view === '2d' ? (
            <>
              <IconButton
                icon={ZoomOut}
                label="Zoom out"
                onClick={() => setZoom((z) => Math.max(0.25, z / 1.2))}
              />
              <span className="hd-zoom">{Math.round(zoom * 100)}%</span>
              <IconButton
                icon={ZoomIn}
                label="Zoom in"
                onClick={() => setZoom((z) => Math.min(4, z * 1.2))}
              />
              <IconButton
                icon={Scan}
                label="Fit to screen (F)"
                onClick={() => setFit((n) => n + 1)}
              />
              <IconButton
                icon={Ruler}
                label="Dimensions"
                pressed={dimensions}
                onClick={() => setDimensions((v) => !v)}
              />
              <IconButton
                icon={LayoutGrid}
                label="Blueprint"
                pressed={blueprint}
                onClick={() => setBlueprint((v) => !v)}
              />
              <select
                aria-label="Units"
                value={unit}
                onChange={(e) => setUnit(e.target.value as Unit)}
              >
                <option value="m">m</option>
                <option value="ft">ft</option>
              </select>
            </>
          ) : (
            <>
              <select
                aria-label="Camera"
                value={camera}
                onChange={(e) => setCameraMode(e.target.value as Camera)}
              >
                <option value="isometric">Isometric</option>
                <option value="orbit">Free orbit</option>
                <option value="walk">Walk through</option>
              </select>
              <IconButton
                icon={Footprints}
                label="Walk through"
                pressed={walking}
                onClick={() => setCameraMode(walking ? 'isometric' : 'walk')}
              />
              <IconButton
                icon={Scan}
                label="Fit to screen (F)"
                disabled={walking}
                onClick={() => setFit((n) => n + 1)}
              />
              <IconButton
                icon={Expand}
                label={cutaway ? 'Show full-height walls' : 'Show low walls'}
                pressed={!cutaway || walking}
                disabled={walking}
                onClick={() => setCutaway((v) => !v)}
              />
              <IconButton
                icon={Tags}
                label="Room labels"
                pressed={labels}
                onClick={() => setLabels((v) => !v)}
              />
            </>
          )}
        </div>
      </div>

      <fieldset className="hd-lock" disabled={readOnly}>
        <Properties
          layout={layout}
          selected={selected}
          unit={unit}
          data={data}
          beds={beds}
          propertyId={propertyId}
          onChange={change}
          onDuplicate={duplicate}
          onRemove={remove}
        />
      </fieldset>

      <footer className="hd-status">
        <span>{layout.items.filter((i) => i.kind === 'room').length} rooms</span>
        <span>{drawnBeds.length} drawn beds</span>
        <span>{bedCount} beds in Nook</span>
        <span>{occupied} occupied</span>
        <span>{available} available</span>
        <span>
          {Math.round(floorArea(layout) * (unit === 'ft' ? 10.7639 : 1) * 10) / 10} {unit}² room
          area
        </span>
        <span role="status" className="hd-message">
          {message}
        </span>
        <span className="hd-save">
          {showPublished
            ? 'Viewing published layout'
            : busy
              ? 'Saving…'
              : dirty
                ? 'Unsaved changes'
                : unpublished
                  ? version
                    ? 'Saved draft, not published'
                    : 'Nothing saved yet'
                  : 'Published'}
        </span>
      </footer>
    </div>
  );
}

const RAIL: Array<[Tool, LucideIcon, string]> = [
  ['select', MousePointer2, 'Select (V)'],
  ['wall', Spline, 'Draw wall (W)'],
  ['room', Square, 'Room'],
  ['door', DoorOpen, 'Door'],
  ['window', AppWindow, 'Window'],
];

const LIBRARY: Array<[string, Kind[]]> = [
  ['Beds', ['singleBed', 'doubleBed', 'bunkBed']],
  ['Furniture', ['wardrobe', 'table']],
  ['Structure', ['bathroom', 'stairs', 'door', 'window']],
];

const NO_BEDS = new Map<string, BedRecord>();

function Thumbnail({ kind }: { kind: Kind }) {
  const { w, d: depth, h } = KINDS[kind];
  // A door's swing needs room below its wall line.
  const tall = kind === 'door' ? w : depth;
  const size = Math.max(w, tall) * 1.25;
  return (
    <svg
      viewBox={`${-size / 2} ${(kind === 'door' ? w / 2 : 0) - size / 2} ${size} ${size}`}
      aria-hidden="true"
    >
      <Symbol2D
        item={{ id: kind, kind, name: '', x: 0, y: 0, w, d: depth, h, rotation: 0 }}
        look="realistic"
        beds={NO_BEDS}
        px={size / 48}
      />
    </svg>
  );
}

function IconButton({
  icon: Icon,
  label,
  pressed,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="hd-icon"
      aria-label={label}
      data-tip={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={17} aria-hidden="true" />
    </button>
  );
}

function Properties({
  layout,
  selected,
  unit,
  data,
  beds,
  propertyId,
  onChange,
  onDuplicate,
  onRemove,
}: {
  layout: Layout;
  selected: Set<string>;
  unit: Unit;
  data: FloorData;
  beds: Map<string, BedRecord>;
  propertyId: string;
  onChange: (layout: Layout) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const item = selected.size === 1 ? layout.items.find((i) => selected.has(i.id)) : undefined;
  const set = (patch: Partial<Item>) =>
    onChange(
      updateItems(layout, selected, (i) => {
        const next: Item = { ...i, ...patch };
        for (const key of ['roomId', 'bedId', 'upperBedId', 'color'] as const)
          if (key in patch && !patch[key]) delete next[key];
        return 'x' in patch || 'y' in patch ? attachToWall(next, layout.items) : next;
      }),
    );

  if (!item)
    return (
      <aside className="hd-props" aria-label="Properties">
        {selected.size ? (
          <>
            <h2>{selected.size} objects selected</h2>
            <button type="button" onClick={onDuplicate}>
              Duplicate
            </button>
            <button type="button" onClick={onRemove}>
              Delete
            </button>
          </>
        ) : (
          <>
            <h2>This floor</h2>
            <Length
              label="Plan width"
              unit={unit}
              value={layout.width}
              min={2}
              onCommit={(width) => onChange({ ...layout, width })}
            />
            <Length
              label="Plan depth"
              unit={unit}
              value={layout.depth}
              min={2}
              onCommit={(depth) => onChange({ ...layout, depth })}
            />
            <Length
              label="Wall height"
              unit={unit}
              value={layout.wallHeight}
              min={2}
              max={6}
              onCommit={(wallHeight) => onChange({ ...layout, wallHeight })}
            />
            <p>
              Pick a tool and click the plan to place an object. For walls, click each corner and
              press Escape to finish. Shift-click selects several.
            </p>
          </>
        )}
      </aside>
    );

  const used = new Set(
    layout.items.filter((i) => i.id !== item.id).flatMap((i) => [i.bedId, i.upperBedId]),
  );
  const roomLabel = (id: string) => data.rooms.find((r) => r.id === id)?.label ?? '?';
  const bedSelect = (label: string, key: 'bedId' | 'upperBedId') => {
    const value = item[key] ?? '';
    const record = value ? beds.get(value) : undefined;
    return (
      <>
        <label>
          {label}
          <select value={value} onChange={(e) => set({ [key]: e.target.value })}>
            <option value="">Not linked</option>
            {value && !record ? <option value={value}>Missing record</option> : null}
            {data.beds
              .filter(
                (b) => !used.has(b.id) && b.id !== item[key === 'bedId' ? 'upperBedId' : 'bedId'],
              )
              .map((b) => (
                <option key={b.id} value={b.id}>
                  Room {roomLabel(b.roomId)} · Bed {b.label}
                </option>
              ))}
          </select>
        </label>
        <p className="hd-state">
          Status: <strong>{STATE_STYLE[bedState(value, beds)].label}</strong>
          {record?.person ? (
            <>
              {' · '}
              <span className="res-name-cell">
                <ResidentAvatar
                  residentId={record.person.id}
                  name={record.person.name}
                  hasPhoto={record.person.hasPhoto}
                  version={record.person.photoVersion}
                  px={28}
                />
                <a href={opsLinks.resident(record.person.id)}>{record.person.name}</a>
              </span>
            </>
          ) : null}
        </p>
        {record ? <a href={opsLinks.bed(record.roomId, record.id)}>Open bed record</a> : null}
        {record?.state === 'AVAILABLE' ? <a href={opsLinks.bookingNew}>Book this bed</a> : null}
      </>
    );
  };

  return (
    <aside className="hd-props" aria-label="Properties">
      <header>
        <h2>{KINDS[item.kind].label}</h2>
        <IconButton icon={Copy} label="Duplicate (⌘D)" onClick={onDuplicate} />
        <IconButton icon={Trash2} label="Delete" onClick={onRemove} />
      </header>
      <label>
        Name
        <input value={item.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} />
      </label>
      {item.kind === 'room' ? (
        <section>
          <h3>Nook record</h3>
          <label>
            Nook room
            <select value={item.roomId ?? ''} onChange={(e) => set({ roomId: e.target.value })}>
              <option value="">Not linked</option>
              {data.rooms
                .filter((r) => !usedRooms(layout, item.id).has(r.id))
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    Room {r.label}
                  </option>
                ))}
            </select>
          </label>
          {item.roomId ? (
            <a href={opsLinks.room(propertyId, item.roomId)}>Open room record</a>
          ) : null}
        </section>
      ) : null}
      {BED_KINDS.includes(item.kind) ? (
        <section>
          <h3>Nook record</h3>
          {bedSelect(item.kind === 'bunkBed' ? 'Lower bed record' : 'Nook bed', 'bedId')}
          {item.kind === 'bunkBed' ? bedSelect('Upper bed record', 'upperBedId') : null}
        </section>
      ) : null}
      <section>
        <h3>Size</h3>
        <div className="hd-pair">
          <Length
            label={item.kind === 'wall' ? 'Length' : 'Width'}
            unit={unit}
            value={item.w}
            min={0.2}
            onCommit={(w) => set({ w })}
          />
          <Length
            label={item.kind === 'wall' ? 'Thickness' : 'Depth'}
            unit={unit}
            value={item.d}
            min={0.05}
            onCommit={(d) => set({ d })}
          />
          {item.h > 0 && item.kind !== 'wall' ? (
            <Length
              label="Height"
              unit={unit}
              value={item.h}
              min={0.1}
              max={10}
              onCommit={(h) => set({ h })}
            />
          ) : null}
        </div>
      </section>
      <section>
        <h3>Position</h3>
        <div className="hd-pair">
          <Length
            label="X position"
            unit={unit}
            value={item.x}
            min={-50}
            onCommit={(x) => set({ x })}
          />
          <Length
            label="Y position"
            unit={unit}
            value={item.y}
            min={-50}
            onCommit={(y) => set({ y })}
          />
          <label>
            Rotation (°)
            <input
              type="number"
              step={15}
              value={item.rotation}
              onChange={(e) =>
                set({ rotation: (((Number(e.target.value) || 0) % 360) + 360) % 360 })
              }
            />
          </label>
        </div>
      </section>
      <section>
        <h3>Appearance</h3>
        <label className="hd-row">
          Colour
          <input
            type="color"
            value={item.color ?? '#c29870'}
            onChange={(e) => set({ color: e.target.value })}
          />
        </label>
        {item.color ? (
          <button type="button" onClick={() => set({ color: '' })}>
            Use default colour
          </button>
        ) : null}
      </section>
    </aside>
  );
}

/** A length typed in the chosen unit, applied when the field is left or Enter is pressed. */
function Length({
  label,
  unit,
  value,
  min,
  max = 200,
  onCommit,
}: {
  label: string;
  unit: Unit;
  value: number;
  min: number;
  max?: number;
  onCommit: (metres: number) => void;
}) {
  const shown = String(toUnit(value, unit));
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const apply = () => {
    const metres = fromUnit(Number(text), unit);
    if (text !== shown && Number.isFinite(metres) && metres >= min && metres <= max)
      onCommit(Math.round(metres * 1000) / 1000);
    else setText(shown);
  };
  return (
    <label>
      {label} ({unit})
      <input
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply();
        }}
      />
    </label>
  );
}
