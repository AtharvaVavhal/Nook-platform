import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  align,
  attachToWall,
  contentBounds,
  createItem,
  extent,
  joinedWall,
  snap,
  toUnit,
  updateItems,
  wallBetween,
  wallEnds,
  type BedRecord,
  type Item,
  type Kind,
  type Layout,
  type Unit,
} from './model';
import { Symbol2D, palette, type Look } from './symbols';

export type Tool = 'select' | Kind;

interface Props {
  layout: Layout;
  beds: Map<string, BedRecord>;
  tool: Tool;
  /** Viewing only: objects can be selected and the plan panned, nothing moves. */
  readOnly: boolean;
  selected: ReadonlySet<string>;
  unit: Unit;
  look: Look;
  dimensions: boolean;
  zoom: number;
  fit: number;
  onZoom: (zoom: number) => void;
  onSelect: (ids: Set<string>) => void;
  /** One finished change: it becomes one undo step. */
  onChange: (layout: Layout) => void;
}

type Point = { x: number; y: number };
type Drag =
  | { mode: 'move'; from: Point; ids: Set<string>; base: Layout; lead: string }
  | { mode: 'resize'; base: Layout; id: string }
  | { mode: 'rotate'; base: Layout; id: string }
  | { mode: 'pan'; from: Point; origin: Point };

const rank = (kind: Kind) =>
  kind === 'room'
    ? 0
    : kind === 'bathroom'
      ? 1
      : kind === 'wall'
        ? 3
        : kind === 'door' || kind === 'window'
          ? 4
          : 2;
const SCALE = 50;

export function Canvas2D(props: Props) {
  const { layout, tool, selected, zoom, look, unit } = props;
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [origin, setOrigin] = useState<Point>({ x: -1, y: -1 });
  const [preview, setPreview] = useState<Layout | null>(null);
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({
    x: null,
    y: null,
  });
  const [wallStart, setWallStart] = useState<Point | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const drag = useRef<Drag | null>(null);
  const fitted = useRef(-1);
  const shown = preview ?? layout;
  const scale = SCALE * zoom; // screen pixels per metre
  const colors = palette(look);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) =>
      setSize({ w: entry!.contentRect.width, h: entry!.contentRect.height }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Fit to screen: once on opening, and whenever asked.
  useEffect(() => {
    if (!size.w || fitted.current === props.fit) return;
    fitted.current = props.fit;
    const boxes = layout.items.map(extent);
    const bounds = boxes.length
      ? {
          left: Math.min(...boxes.map((b) => b.left)),
          right: Math.max(...boxes.map((b) => b.right)),
          top: Math.min(...boxes.map((b) => b.top)),
          bottom: Math.max(...boxes.map((b) => b.bottom)),
        }
      : { left: 0, right: layout.width, top: 0, bottom: layout.depth };
    const next = Math.min(
      4,
      Math.max(
        0.25,
        Math.min(
          size.w / (bounds.right - bounds.left + 3),
          size.h / (bounds.bottom - bounds.top + 3),
        ) / SCALE,
      ),
    );
    props.onZoom(next);
    setOrigin({
      x: (bounds.left + bounds.right) / 2 - size.w / (SCALE * next) / 2,
      y: (bounds.top + bounds.bottom) / 2 - size.h / (SCALE * next) / 2,
    });
  }, [size, props.fit]);

  // The wheel listener must be non-passive to stop the page scrolling while zooming.
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      props.onZoom(Math.min(4, Math.max(0.25, zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08))));
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  });

  useEffect(() => setWallStart(null), [tool]);
  useEffect(() => {
    const stop = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') setWallStart(null);
    };
    window.addEventListener('keydown', stop);
    return () => window.removeEventListener('keydown', stop);
  }, []);

  const point = (e: { clientX: number; clientY: number }): Point => {
    const box = ref.current!.getBoundingClientRect();
    return {
      x: origin.x + (e.clientX - box.left) / scale,
      y: origin.y + (e.clientY - box.top) / scale,
    };
  };

  /** Wall points snap to wall ends, then to straight horizontal or vertical runs, then to the grid. */
  const wallPoint = (p: Point): Point => {
    for (const wall of layout.items.filter((i) => i.kind === 'wall'))
      for (const end of wallEnds(wall)) if (Math.hypot(end.x - p.x, end.y - p.y) < 0.25) return end;
    const next = { x: snap(p.x), y: snap(p.y) };
    if (wallStart) {
      if (Math.abs(next.x - wallStart.x) < 0.2) next.x = wallStart.x;
      if (Math.abs(next.y - wallStart.y) < 0.2) next.y = wallStart.y;
    }
    return next;
  };

  function down(e: PointerEvent) {
    ref.current!.setPointerCapture(e.pointerId);
    const p = point(e);
    const target = e.target as Element;
    const handle = target.getAttribute('data-handle') as 'resize' | 'rotate' | null;
    const id = target.closest('[data-id]')?.getAttribute('data-id') ?? null;

    if (e.button === 1) {
      drag.current = { mode: 'pan', from: { x: e.clientX, y: e.clientY }, origin };
      return;
    }
    if (tool === 'wall') {
      const next = wallPoint(p);
      if (!wallStart) return setWallStart(next);
      const wall = wallBetween(wallStart, next, layout);
      if (!wall) return setWallStart(null);
      props.onChange({ ...layout, items: [...layout.items, wall] });
      setWallStart(next);
      return;
    }
    if (tool !== 'select') {
      const item = attachToWall(createItem(tool, p.x, p.y, layout), layout.items);
      props.onChange({ ...layout, items: [...layout.items, item] });
      props.onSelect(new Set([item.id]));
      return;
    }
    if (handle) {
      drag.current = { mode: handle, base: layout, id: [...selected][0]! };
      return;
    }
    if (!id) {
      if (!e.shiftKey) props.onSelect(new Set());
      drag.current = { mode: 'pan', from: { x: e.clientX, y: e.clientY }, origin };
      return;
    }
    const ids = new Set(selected);
    if (e.shiftKey) {
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
    } else if (!ids.has(id)) {
      ids.clear();
      ids.add(id);
    }
    props.onSelect(ids);
    if (props.readOnly)
      drag.current = { mode: 'pan', from: { x: e.clientX, y: e.clientY }, origin };
    else if (ids.has(id)) drag.current = { mode: 'move', from: p, ids, base: layout, lead: id };
  }

  function move(e: PointerEvent) {
    const p = point(e);
    if (tool === 'wall') setCursor(wallPoint(p));
    const d = drag.current;
    if (!d) return;
    if (d.mode === 'pan') {
      setOrigin({
        x: d.origin.x - (e.clientX - d.from.x) / scale,
        y: d.origin.y - (e.clientY - d.from.y) / scale,
      });
      return;
    }
    if (d.mode === 'move') {
      let dx = snap(p.x - d.from.x);
      let dy = snap(p.y - d.from.y);
      if (dx === 0 && dy === 0) return setPreview(null);
      const lead = d.base.items.find((i) => i.id === d.lead)!;
      const others = d.base.items.filter((i) => !d.ids.has(i.id));
      // Besides edges and centres, furniture snaps flush against the inner faces of walls.
      const found = align({ ...lead, x: lead.x + dx, y: lead.y + dy }, others, 0.12);
      dx += found.dx;
      dy += found.dy;
      setGuides({ x: found.guideX, y: found.guideY });
      setPreview(
        updateItems(d.base, d.ids, (i) => {
          const moved = { ...i, x: i.x + dx, y: i.y + dy };
          return d.ids.size === 1 ? attachToWall(moved, d.base.items) : moved;
        }),
      );
      return;
    }
    const item = d.base.items.find((i) => i.id === d.id)!;
    const r = (item.rotation * Math.PI) / 180;
    if (d.mode === 'resize') {
      const dx = p.x - item.x;
      const dy = p.y - item.y;
      const w = Math.max(0.2, snap(2 * Math.abs(dx * Math.cos(r) + dy * Math.sin(r))));
      const depth =
        item.kind === 'wall' || item.kind === 'door' || item.kind === 'window'
          ? item.d
          : Math.max(0.2, snap(2 * Math.abs(-dx * Math.sin(r) + dy * Math.cos(r))));
      setPreview(updateItems(d.base, new Set([d.id]), (i) => ({ ...i, w, d: depth })));
    } else {
      const angle = (Math.atan2(p.y - item.y, p.x - item.x) * 180) / Math.PI + 90;
      const rotation = (snap(angle, e.shiftKey ? 1 : 15) + 360) % 360;
      setPreview(updateItems(d.base, new Set([d.id]), (i) => ({ ...i, rotation })));
    }
  }

  function up() {
    if (preview) props.onChange(preview);
    setPreview(null);
    setGuides({ x: null, y: null });
    drag.current = null;
  }

  const view = `${origin.x} ${origin.y} ${(size.w || 800) / scale} ${(size.h || 600) / scale}`;
  const px = 1 / scale;
  const only = selected.size === 1 ? shown.items.find((i) => selected.has(i.id)) : undefined;
  const measure = (m: number) => `${toUnit(m, unit).toFixed(2)} ${unit}`;
  const walls = shown.items.filter((i) => i.kind === 'wall');
  const outer = walls.length ? walls.map(extent) : shown.items.map(extent);
  const bounds = outer.length
    ? {
        left: Math.min(...outer.map((b) => b.left)),
        right: Math.max(...outer.map((b) => b.right)),
        top: Math.min(...outer.map((b) => b.top)),
        bottom: Math.max(...outer.map((b) => b.bottom)),
      }
    : null;

  return (
    <svg
      ref={ref}
      className={`hd-canvas hd-canvas--${tool === 'select' ? 'select' : 'draw'} hd-look--${look}`}
      viewBox={view}
      role="application"
      aria-label="Floor plan editor"
      data-fit={contentBounds(layout).span.toFixed(1)}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <defs>
        <pattern id="hd-minor" width="0.5" height="0.5" patternUnits="userSpaceOnUse">
          <path d="M0.5 0H0V0.5" fill="none" className="hd-grid-minor" strokeWidth={px} />
        </pattern>
        <pattern id="hd-major" width="1" height="1" patternUnits="userSpaceOnUse">
          <rect width="1" height="1" fill="url(#hd-minor)" />
          <path d="M1 0H0V1" fill="none" className="hd-grid-major" strokeWidth={px} />
        </pattern>
      </defs>
      <rect x={origin.x} y={origin.y} width="100%" height="100%" fill={colors.paper} />
      <rect
        x={origin.x}
        y={origin.y}
        width={(size.w || 800) / scale}
        height={(size.h || 600) / scale}
        fill="url(#hd-major)"
      />
      <rect
        width={shown.width}
        height={shown.depth}
        fill="none"
        className="hd-plot"
        strokeWidth={px}
        strokeDasharray={`${6 * px} ${5 * px}`}
      />
      {[...shown.items]
        .sort((a, b) => rank(a.kind) - rank(b.kind))
        .map((item) => {
          const drawn = item.kind === 'wall' ? joinedWall(item, shown.items) : item;
          return (
            <g
              key={item.id}
              data-id={item.id}
              transform={`translate(${drawn.x} ${drawn.y}) rotate(${drawn.rotation})`}
            >
              <Symbol2D item={drawn} look={look} beds={props.beds} px={px} />
              {selected.has(item.id) ? (
                <rect
                  className="hd-selection"
                  x={-drawn.w / 2 - 3 * px}
                  y={-drawn.d / 2 - 3 * px}
                  width={drawn.w + 6 * px}
                  height={drawn.d + 6 * px}
                  strokeWidth={1.5 * px}
                />
              ) : null}
            </g>
          );
        })}
      {/* Names and sizes are drawn last so furniture never hides them. */}
      {shown.items
        .filter((i) => i.kind === 'room' || i.kind === 'bathroom')
        .map((i) => (
          <text
            key={i.id}
            x={i.x}
            y={i.y}
            textAnchor="middle"
            className="hd-label"
            fontSize={12 * px}
          >
            <tspan fontWeight={600}>{i.name}</tspan>
            {props.dimensions && i.w * scale > 90 ? (
              <>
                <tspan x={i.x} dy={14 * px} fontSize={10.5 * px}>
                  {toUnit(i.w, unit)} × {toUnit(i.d, unit)} {unit}
                </tspan>
                <tspan x={i.x} dy={13 * px} fontSize={10.5 * px}>
                  {Math.round(i.w * i.d * (unit === 'ft' ? 10.7639 : 1) * 10) / 10} {unit}²
                </tspan>
              </>
            ) : null}
          </text>
        ))}
      {props.dimensions && bounds ? (
        <g className="hd-dimension" strokeWidth={px} fontSize={11 * px}>
          <Dimension
            from={{ x: bounds.left, y: bounds.top }}
            to={{ x: bounds.right, y: bounds.top }}
            offset={-28 * px}
            px={px}
            text={measure(bounds.right - bounds.left)}
          />
          <Dimension
            from={{ x: bounds.left, y: bounds.bottom }}
            to={{ x: bounds.left, y: bounds.top }}
            offset={-28 * px}
            px={px}
            text={measure(bounds.bottom - bounds.top)}
          />
        </g>
      ) : null}
      {guides.x !== null ? (
        <line
          x1={guides.x}
          x2={guides.x}
          y1={origin.y}
          y2={origin.y + size.h / scale}
          className="hd-guide"
          strokeWidth={px}
        />
      ) : null}
      {guides.y !== null ? (
        <line
          y1={guides.y}
          y2={guides.y}
          x1={origin.x}
          x2={origin.x + size.w / scale}
          className="hd-guide"
          strokeWidth={px}
        />
      ) : null}
      {wallStart && cursor && tool === 'wall' ? (
        <g className="hd-dimension" strokeWidth={px} fontSize={11 * px}>
          <line
            x1={wallStart.x}
            y1={wallStart.y}
            x2={cursor.x}
            y2={cursor.y}
            stroke="#7657f6"
            strokeWidth={0.15}
            opacity={0.5}
          />
          <circle cx={cursor.x} cy={cursor.y} r={4 * px} fill="#7657f6" />
          <text x={cursor.x + 10 * px} y={cursor.y - 10 * px}>
            {measure(Math.hypot(cursor.x - wallStart.x, cursor.y - wallStart.y))}
          </text>
        </g>
      ) : null}
      {only && tool === 'select' && !props.readOnly ? (
        <Handles
          item={only}
          px={px}
          text={`${toUnit(only.w, unit)} × ${toUnit(only.d, unit)} ${unit}`}
        />
      ) : null}
    </svg>
  );
}

function Dimension({
  from,
  to,
  offset,
  px,
  text,
}: {
  from: Point;
  to: Point;
  offset: number;
  px: number;
  text: string;
}) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
  return (
    <g transform={`translate(${from.x} ${from.y}) rotate(${angle})`}>
      <line x1={0} y1={-4 * px} x2={0} y2={offset - 5 * px} />
      <line x1={length} y1={-4 * px} x2={length} y2={offset - 5 * px} />
      <line x1={0} y1={offset} x2={length} y2={offset} />
      {[0, length].map((x) => (
        <line key={x} x1={x - 4 * px} y1={offset + 4 * px} x2={x + 4 * px} y2={offset - 4 * px} />
      ))}
      <text x={length / 2} y={offset - 5 * px} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

function Handles({ item, px, text }: { item: Item; px: number; text: string }) {
  const corners = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sy) => ({ x: (sx * item.w) / 2, y: (sy * item.d) / 2 })),
  );
  return (
    <g transform={`translate(${item.x} ${item.y}) rotate(${item.rotation})`}>
      <line
        y1={-item.d / 2}
        y2={-item.d / 2 - 22 * px}
        x1={0}
        x2={0}
        stroke="#7657f6"
        strokeWidth={px}
      />
      <circle
        data-handle="rotate"
        cy={-item.d / 2 - 22 * px}
        r={6 * px}
        className="hd-handle"
        strokeWidth={1.5 * px}
      />
      {corners.map((c) => (
        <rect
          key={`${c.x}|${c.y}`}
          data-handle="resize"
          x={c.x - 5 * px}
          y={c.y - 5 * px}
          width={10 * px}
          height={10 * px}
          rx={2 * px}
          className="hd-handle"
          strokeWidth={1.5 * px}
        />
      ))}
      <text y={item.d / 2 + 20 * px} textAnchor="middle" fontSize={11 * px} className="hd-label">
        {text}
      </text>
    </g>
  );
}
