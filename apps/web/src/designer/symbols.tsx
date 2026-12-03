// Top-down architectural drawing of each object, in metres. Used by the plan and by the library thumbnails.
import { STATE_STYLE, bedState, type BedRecord, type Item } from './model';
import type { Mode } from './materials';

export type Look = Mode | 'blueprint';

export function palette(look: Look) {
  return look === 'blueprint'
    ? {
        ink: '#dbe6ff',
        wall: '#e8efff',
        paper: '#173a6b',
        room: 'none',
        soft: 'none',
        wood: 'none',
        glass: 'none',
        wet: 'none',
        accent: '#ffd166',
      }
    : look === 'realistic'
      ? {
          ink: '#4b4263',
          wall: '#4a4452',
          paper: '#fff',
          room: '#ead9c3',
          soft: '#f7f4ee',
          wood: '#c29870',
          glass: '#b9dcf2',
          wet: '#d8e8ea',
          accent: '#7657f6',
        }
      : {
          ink: '#4d4870',
          wall: '#26233d',
          paper: '#fff',
          room: '#f7f5fd',
          soft: '#fff',
          wood: '#ece9f4',
          glass: '#d3e6f6',
          wet: '#eef4f7',
          accent: '#7657f6',
        };
}

export function Symbol2D({
  item,
  look,
  beds,
  px,
}: {
  item: Item;
  look: Look;
  beds: Map<string, BedRecord>;
  px: number;
}) {
  const c = palette(look);
  const { w, d, kind } = item;
  const line = { stroke: c.ink, strokeWidth: px, vectorEffect: undefined };
  const box = (x: number, y: number, bw: number, bh: number, fill: string, rx = 0) => (
    <rect x={x} y={y} width={bw} height={bh} rx={rx} fill={fill} {...line} />
  );
  const own = look === 'blueprint' ? undefined : item.color;
  const cover = (bedId: string | undefined) =>
    look === 'occupancy'
      ? STATE_STYLE[bedState(bedId, beds)].color
      : look === 'realistic'
        ? '#56669f'
        : c.wood;

  switch (kind) {
    case 'wall':
      return <rect x={-w / 2} y={-d / 2} width={w} height={d} fill={own ?? c.wall} />;
    case 'room':
      return (
        <rect
          x={-w / 2}
          y={-d / 2}
          width={w}
          height={d}
          fill={look === 'occupancy' ? c.room : (own ?? c.room)}
        />
      );
    case 'door':
      return (
        <>
          <rect x={-w / 2} y={-d / 2 - px} width={w} height={d + 2 * px} fill={c.paper} />
          <line x1={-w / 2} x2={-w / 2} y1={0} y2={w} stroke={c.ink} strokeWidth={3 * px} />
          <path
            d={`M ${-w / 2} ${w} A ${w} ${w} 0 0 0 ${w / 2} 0`}
            fill="none"
            strokeDasharray={`${4 * px} ${3 * px}`}
            {...line}
          />
          <rect x={-w / 2 - px} y={-d / 2} width={3 * px} height={d} fill={c.ink} />
          <rect x={w / 2 - 2 * px} y={-d / 2} width={3 * px} height={d} fill={c.ink} />
        </>
      );
    case 'window':
      return (
        <>
          {box(-w / 2, -d / 2, w, d, c.glass)}
          <line x1={-w / 2} x2={w / 2} y1={0} y2={0} {...line} />
        </>
      );
    case 'singleBed':
    case 'doubleBed':
    case 'bunkBed': {
      const pillows = kind === 'doubleBed' ? [-w / 4, w / 4] : [0];
      const pw = Math.min(0.6, w * 0.7);
      return (
        <>
          {box(-w / 2, -d / 2, w, d, own ?? c.soft, 0.06)}
          {box(-w / 2, -d / 2, w, 0.08, c.wood)}
          {pillows.map((x) => (
            <rect
              key={x}
              x={x - pw / 2}
              y={-d / 2 + 0.14}
              width={pw}
              height={0.28}
              rx={0.08}
              fill={c.soft}
              {...line}
            />
          ))}
          {box(-w / 2 + 0.04, -d / 2 + 0.55, w - 0.08, d - 0.6, cover(item.bedId), 0.05)}
          {kind === 'bunkBed' ? (
            <>
              {box(0, -d / 2 + 0.55, w / 2 - 0.04, d - 0.6, cover(item.upperBedId), 0.05)}
              {[0, 1, 2, 3].map((i) => (
                <line
                  key={i}
                  x1={w / 2 - 0.22}
                  x2={w / 2}
                  y1={0.15 + i * 0.14}
                  y2={0.15 + i * 0.14}
                  {...line}
                />
              ))}
            </>
          ) : (
            <line
              x1={-w / 2 + 0.04}
              x2={w / 2 - 0.04}
              y1={-d / 2 + 0.72}
              y2={-d / 2 + 0.72}
              {...line}
            />
          )}
        </>
      );
    }
    case 'table':
      return (
        <>
          {box(-w / 2, -d / 2, w, d, own ?? c.wood, 0.02)}
          {box(-0.2, d / 2 - 0.08, 0.4, 0.36, c.soft, 0.1)}
        </>
      );
    case 'wardrobe':
      return (
        <>
          {box(-w / 2, -d / 2, w, d, own ?? c.wood)}
          <line x1={0} x2={0} y1={-d / 2} y2={d / 2} {...line} />
          <line x1={-w / 2} x2={0} y1={-d / 2} y2={d / 2} {...line} opacity={0.4} />
          <line x1={w / 2} x2={0} y1={-d / 2} y2={d / 2} {...line} opacity={0.4} />
        </>
      );
    case 'stairs': {
      const steps = 12;
      return (
        <>
          {box(-w / 2, -d / 2, w, d, own ?? c.soft)}
          {Array.from({ length: steps - 1 }, (_, i) => (
            <line
              key={i}
              x1={-w / 2}
              x2={w / 2}
              y1={-d / 2 + ((i + 1) * d) / steps}
              y2={-d / 2 + ((i + 1) * d) / steps}
              {...line}
            />
          ))}
          <path
            d={`M 0 ${d / 2 - 0.15} V ${-d / 2 + 0.25} m -0.12 0.18 l 0.12 -0.18 l 0.12 0.18`}
            fill="none"
            stroke={c.accent}
            strokeWidth={2 * px}
          />
        </>
      );
    }
    case 'bathroom':
      return (
        <>
          {box(-w / 2, -d / 2, w, d, own ?? c.wet)}
          {box(-w / 2 + 0.1, -d / 2 + 0.05, 0.5, 0.38, c.soft, 0.1)}
          <circle cx={-w / 2 + 0.35} cy={-d / 2 + 0.24} r={0.11} fill="none" {...line} />
          {box(w / 2 - 0.53, -d / 2 + 0.03, 0.42, 0.18, c.soft, 0.03)}
          <ellipse
            cx={w / 2 - 0.32}
            cy={-d / 2 + 0.44}
            rx={0.18}
            ry={0.23}
            fill={c.soft}
            {...line}
          />
          {box(-w / 2 + 0.03, d / 2 - 0.89, 0.86, 0.86, 'none')}
          <line
            x1={-w / 2 + 0.03}
            y1={d / 2 - 0.89}
            x2={-w / 2 + 0.89}
            y2={d / 2 - 0.03}
            {...line}
            opacity={0.5}
          />
          <circle cx={-w / 2 + 0.46} cy={d / 2 - 0.46} r={0.05} fill="none" {...line} />
        </>
      );
  }
}
