// A small cube that turns with the camera. Clicking a visible face looks from that side.
export type Face = 'top' | 'front' | 'back' | 'left' | 'right';
export type Axes = [number, number, number, number, number, number, number, number, number];

type V = [number, number, number];
const FACES: Array<{ face: Face; label: string; normal: V; corners: V[] }> = [
  {
    face: 'top',
    label: 'Top',
    normal: [0, 1, 0],
    corners: [
      [-1, 1, -1],
      [1, 1, -1],
      [1, 1, 1],
      [-1, 1, 1],
    ],
  },
  {
    face: 'front',
    label: 'Front',
    normal: [0, 0, 1],
    corners: [
      [-1, 1, 1],
      [1, 1, 1],
      [1, -1, 1],
      [-1, -1, 1],
    ],
  },
  {
    face: 'back',
    label: 'Back',
    normal: [0, 0, -1],
    corners: [
      [1, 1, -1],
      [-1, 1, -1],
      [-1, -1, -1],
      [1, -1, -1],
    ],
  },
  {
    face: 'right',
    label: 'Right',
    normal: [1, 0, 0],
    corners: [
      [1, 1, 1],
      [1, 1, -1],
      [1, -1, -1],
      [1, -1, 1],
    ],
  },
  {
    face: 'left',
    label: 'Left',
    normal: [-1, 0, 0],
    corners: [
      [-1, 1, -1],
      [-1, 1, 1],
      [-1, -1, 1],
      [-1, -1, -1],
    ],
  },
];

/** `axes` is the camera's right, up and backward directions in world space. */
export function ViewCube({ axes, onFace }: { axes: Axes; onFace: (face: Face) => void }) {
  const [rx, ry, rz, ux, uy, uz, bx, by, bz] = axes;
  const project = ([x, y, z]: V) =>
    `${(x * rx + y * ry + z * rz) * 20},${-(x * ux + y * uy + z * uz) * 20}`;
  return (
    <svg className="hd-cube" viewBox="-38 -38 76 76" role="group" aria-label="View orientation">
      {FACES.map(({ face, label, normal, corners }) => {
        const facing = normal[0] * bx + normal[1] * by + normal[2] * bz;
        if (facing < 0.05) return null;
        const centre = corners.reduce<V>(
          (sum, c) => [sum[0] + c[0] / 4, sum[1] + c[1] / 4, sum[2] + c[2] / 4],
          [0, 0, 0],
        );
        const [tx, ty] = project(centre).split(',').map(Number);
        return (
          <g
            key={face}
            role="button"
            tabIndex={0}
            aria-label={`${label} view`}
            onClick={() => onFace(face)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onFace(face);
            }}
          >
            <polygon points={corners.map(project).join(' ')} />
            {facing > 0.35 ? (
              <text x={tx} y={ty} textAnchor="middle" dominantBaseline="middle">
                {label}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
