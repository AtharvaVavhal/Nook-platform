import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {
  EYE_HEIGHT,
  freeSpot,
  obstacles,
  toParts,
  walk,
  type Obstacle,
  type Part,
} from './geometry';
import { createMaterials, type Mode } from './materials';
import { bedState, contentBounds, type BedRecord, type Layout } from './model';
import { ViewCube, type Axes, type Face } from './ViewCube';

export type Camera = 'isometric' | 'orbit' | 'walk';

interface Props {
  layout: Layout;
  beds: Map<string, BedRecord>;
  selected: ReadonlySet<string>;
  camera: Camera;
  mode: Mode;
  cutaway: boolean;
  labels: boolean;
  /** Changes when the user asks to fit the building to the screen. */
  fit: number;
  onSelect: (ids: Set<string>) => void;
  onExitWalk: () => void;
  /** 3D cannot be used: the editor goes back to 2D with this explanation. */
  onUnavailable: (reason: string) => void;
}

interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  ortho: THREE.OrthographicCamera;
  perspective: THREE.PerspectiveCamera;
  camera: THREE.Camera;
  controls: OrbitControls | null;
  content: THREE.Group;
  sun: THREE.DirectionalLight;
  obstacles: Obstacle[];
  render: () => void;
  resize: () => void;
}

const WALK_KEYS: Record<string, [number, number]> = {
  w: [1, 0],
  arrowup: [1, 0],
  s: [-1, 0],
  arrowdown: [-1, 0],
  a: [0, -1],
  arrowleft: [0, -1],
  d: [0, 1],
  arrowright: [0, 1],
};

function label(text: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 72;
  const g = canvas.getContext('2d')!;
  g.fillStyle = 'rgba(23,19,56,0.88)';
  g.beginPath();
  g.roundRect(4, 4, 312, 64, 18);
  g.fill();
  g.fillStyle = '#ffffff';
  g.font = '600 30px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text.slice(0, 18), 160, 38);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
  sprite.scale.set(2, 0.45, 1);
  return sprite;
}

/** Unit shapes shared by every mesh; rounded boxes are cached per size because their corners must not stretch. */
function createShapes() {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const cylinder = new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
  const soft = new Map<string, THREE.BufferGeometry>();
  return {
    mesh(part: Part, material: THREE.Material) {
      if (part.shape === 'soft') {
        const key = `${part.w}|${part.h}|${part.d}`;
        let geometry = soft.get(key);
        if (!geometry) {
          geometry = new RoundedBoxGeometry(
            part.w,
            part.h,
            part.d,
            3,
            Math.min(part.w, part.h, part.d) * 0.42,
          );
          soft.set(key, geometry);
        }
        return new THREE.Mesh(geometry, material);
      }
      const mesh = new THREE.Mesh(part.shape === 'box' ? box : cylinder, material);
      mesh.scale.set(part.w, part.h, part.d);
      return mesh;
    },
    dispose() {
      box.dispose();
      cylinder.dispose();
      soft.forEach((g) => g.dispose());
    },
  };
}

function clearGroup(group: THREE.Group) {
  for (const child of [...group.children]) {
    if (child instanceof THREE.Sprite) {
      child.material.map?.dispose();
      child.material.dispose();
    }
    if (child instanceof THREE.LineSegments) {
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
    group.remove(child);
  }
}

export default function View3D(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const assets = useRef<{
    materials: ReturnType<typeof createMaterials>;
    shapes: ReturnType<typeof createShapes>;
  } | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [lost, setLost] = useState(false);
  const [axes, setAxes] = useState<Axes>([1, 0, 0, 0, 1, 0, 0, 0, 1]);

  useEffect(() => {
    const node = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('webgl2');
      if (!context) throw new Error('no webgl2');
      renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true });
    } catch {
      latest.current.onUnavailable(
        '3D needs WebGL2, which this browser or device did not provide. The 2D editor works normally.',
      );
      return;
    }
    const sharp = Math.min(window.devicePixelRatio, 2);
    let ratio = sharp;
    renderer.setPixelRatio(ratio);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.domElement.setAttribute('aria-label', '3D view of the floor');
    renderer.domElement.tabIndex = 0;
    node.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#eeebf7');
    const generator = new THREE.PMREMGenerator(renderer);
    const environment = generator.fromScene(new RoomEnvironment(), 0.04);
    generator.dispose();
    scene.environment = environment.texture;
    scene.environmentIntensity = 0.45;

    const sun = new THREE.DirectionalLight('#fff6ea', 1.7);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0002;
    sun.shadow.normalBias = 0.025;
    sun.shadow.radius = 4;
    const content = new THREE.Group();
    scene.add(new THREE.HemisphereLight('#ffffff', '#8f88a8', 0.75), sun, sun.target, content);

    const ortho = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 600);
    const perspective = new THREE.PerspectiveCamera(50, 1, 0.05, 600);
    const s: Stage = {
      renderer,
      scene,
      ortho,
      perspective,
      camera: ortho,
      controls: null,
      content,
      sun,
      obstacles: [],
      render: () => undefined,
      resize: () => undefined,
    };

    // Rendered on demand: nothing runs while the view is still. Slow frames lower the resolution once.
    let frame = 0;
    let slow = 0;
    s.render = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const started = performance.now();
        renderer.render(scene, s.camera);
        slow = performance.now() - started > 28 ? slow + 1 : 0;
        if (slow > 20 && ratio > 1) {
          ratio = 1;
          renderer.setPixelRatio(ratio);
          s.resize();
        }
        const e = s.camera.matrixWorld.elements;
        const next = [0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => Math.round(e[i]! * 100) / 100) as Axes;
        setAxes((old) => (old.some((v, i) => v !== next[i]) ? next : old));
      });
    };
    s.resize = () => {
      const { clientWidth: w, clientHeight: h } = node;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      perspective.aspect = w / h;
      perspective.updateProjectionMatrix();
      const half = (ortho.top - ortho.bottom) / 2;
      ortho.left = (-half * w) / h;
      ortho.right = (half * w) / h;
      ortho.updateProjectionMatrix();
      s.render();
    };
    const observer = new ResizeObserver(s.resize);
    observer.observe(node);

    const canvas = renderer.domElement;
    const onLost = (e: Event) => {
      e.preventDefault();
      setLost(true);
    };
    const onRestored = () => {
      setLost(false);
      s.render();
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    // A press that does not move is a selection; a drag belongs to the camera (or turns the walker's head).
    let press: { x: number; y: number } | null = null;
    let look: { x: number; y: number } | null = null;
    const turn = (dx: number, dy: number) => {
      perspective.rotation.y -= dx * 0.0035;
      perspective.rotation.x = Math.max(-1.2, Math.min(1.2, perspective.rotation.x - dy * 0.0035));
      s.render();
    };
    const onDown = (e: PointerEvent) => {
      canvas.focus();
      canvas.setPointerCapture(e.pointerId);
      press = look = { x: e.clientX, y: e.clientY };
    };
    const onMove = (e: PointerEvent) => {
      if (latest.current.camera !== 'walk' || !look) return;
      turn(look.x - e.clientX, look.y - e.clientY);
      look = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      look = null;
      if (latest.current.camera === 'walk') return;
      if (!press || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) return;
      const box = canvas.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(
        new THREE.Vector2(
          ((e.clientX - box.left) / box.width) * 2 - 1,
          -((e.clientY - box.top) / box.height) * 2 + 1,
        ),
        s.camera,
      );
      const hit = ray
        .intersectObjects(content.children, false)
        .find((h) => h.object instanceof THREE.Mesh);
      const id = hit?.object.userData.itemId as string | undefined;
      latest.current.onSelect(new Set(id ? [id] : []));
    };

    // Walking runs while a key is held, at a walking pace whatever the frame rate.
    const held = new Set<string>();
    let walking = 0;
    let last = 0;
    const step = (now: number) => {
      walking = 0;
      const seconds = Math.min(0.05, (now - last) / 1000);
      last = now;
      let forward = 0;
      let side = 0;
      for (const key of held) {
        forward += WALK_KEYS[key]?.[0] ?? 0;
        side += WALK_KEYS[key]?.[1] ?? 0;
      }
      if (latest.current.camera !== 'walk' || (!forward && !side)) return;
      const yaw = perspective.rotation.y;
      const length = Math.hypot(forward, side) || 1;
      const distance = ((held.has('shift') ? 3.2 : 1.7) * seconds) / length;
      const next = walk(
        { x: perspective.position.x, y: perspective.position.z },
        (-Math.sin(yaw) * forward + Math.cos(yaw) * side) * distance,
        (-Math.cos(yaw) * forward - Math.sin(yaw) * side) * distance,
        s.obstacles,
      );
      perspective.position.set(next.x, EYE_HEIGHT, next.y);
      node.dataset.walker = `${next.x.toFixed(2)},${next.y.toFixed(2)}`;
      s.render();
      walking = requestAnimationFrame(step);
    };
    const onKey = (e: KeyboardEvent) => {
      if (latest.current.camera !== 'walk') return;
      if ((e.target as HTMLElement).closest?.('input, select, textarea')) return;
      const key = e.key.toLowerCase();
      if (key === 'escape') return latest.current.onExitWalk();
      if (key === 'shift') held.add(key);
      if (!WALK_KEYS[key]) return;
      e.preventDefault();
      held.add(key);
      if (!walking) {
        last = performance.now() - 16;
        walking = requestAnimationFrame(step);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => held.delete(e.key.toLowerCase());
    const release = () => held.clear();
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);

    stage.current = s;
    assets.current = { materials: createMaterials(), shapes: createShapes() };

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(walking);
      observer.disconnect();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
      canvas.removeEventListener('webglcontextlost', onLost);
      s.controls?.dispose();
      clearGroup(content);
      assets.current?.materials.dispose();
      assets.current?.shapes.dispose();
      environment.dispose();
      sun.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      stage.current = null;
    };
  }, []);

  // Rebuild the meshes whenever the shared layout, occupancy, look or selection changes.
  useEffect(() => {
    const s = stage.current;
    const a = assets.current;
    if (!s || !a) return;
    clearGroup(s.content);
    const { layout, beds, mode, selected } = props;
    const walking = props.camera === 'walk';
    // Drawing-style looks are shown with true colours; the realistic look is tone mapped like a photo.
    s.renderer.toneMapping =
      mode === 'realistic' ? THREE.ACESFilmicToneMapping : THREE.NeutralToneMapping;
    s.scene.environmentIntensity = mode === 'realistic' ? 0.45 : 0.15;
    const roomState = (roomId: string | null) => {
      const own = [...beds.values()].filter((b) => b.roomId === roomId);
      if (!roomId || !own.length) return null;
      // A room reads as available while any of its beds is free.
      return own.some((b) => bedState(b.id, beds) === 'AVAILABLE') ? '#cfeadd' : '#ddd5fb';
    };
    const edges =
      mode === 'architectural' ? new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)) : null;
    const outline: number[] = [];
    for (const part of toParts(layout, { cutaway: props.cutaway && !walking })) {
      const mesh = a.shapes.mesh(
        part,
        a.materials.get(part, mode, beds, roomState, selected.has(part.itemId)),
      );
      mesh.position.set(part.x, part.y, part.z);
      mesh.rotation.y = (-part.rotation * Math.PI) / 180;
      mesh.castShadow = part.surface !== 'glass' && part.surface !== 'ground' && part.h > 0.02;
      mesh.receiveShadow = true;
      mesh.userData.itemId = part.itemId;
      s.content.add(mesh);
      if (edges && part.surface === 'wall') {
        mesh.updateMatrix();
        const positions = edges.attributes.position!;
        const v = new THREE.Vector3();
        for (let i = 0; i < positions.count; i++) {
          v.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrix);
          outline.push(v.x, v.y, v.z);
        }
      }
    }
    edges?.dispose();
    if (outline.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(outline, 3));
      s.content.add(
        new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: '#8b85a6' })),
      );
    }
    if (props.labels)
      for (const item of layout.items.filter((i) => i.kind === 'room')) {
        const own = [...beds.values()].filter((b) => b.roomId === item.roomId);
        const free = own.filter((b) => b.state === 'AVAILABLE').length;
        const sprite = label(
          mode === 'occupancy' && own.length ? `${item.name} · ${free} free` : item.name,
        );
        sprite.position.set(
          item.x,
          props.cutaway && !walking ? 1.55 : layout.wallHeight - 0.3,
          item.y,
        );
        s.content.add(sprite);
      }
    s.obstacles = obstacles(layout);
    s.render();
  }, [
    props.layout,
    props.beds,
    props.selected,
    props.mode,
    props.cutaway,
    props.labels,
    props.camera,
  ]);

  /** Frames the drawn building from one side. */
  const place = (face: Face | 'corner') => {
    const s = stage.current;
    if (!s || !s.controls) return;
    const bounds = contentBounds(latest.current.layout);
    const centre = new THREE.Vector3(bounds.x, 0.6, bounds.y);
    const away = bounds.span * 1.6 + 6;
    const direction = {
      corner: new THREE.Vector3(0.62, 0.7, 0.62),
      top: new THREE.Vector3(0, 1, 0.001),
      front: new THREE.Vector3(0, 0.25, 1),
      back: new THREE.Vector3(0, 0.25, -1),
      right: new THREE.Vector3(1, 0.25, 0),
      left: new THREE.Vector3(-1, 0.25, 0),
    }[face].normalize();
    const half = bounds.span * 0.62;
    s.ortho.top = half;
    s.ortho.bottom = -half;
    s.ortho.zoom = 1;
    s.camera.position.copy(centre).addScaledVector(direction, away);
    s.controls.target.copy(centre);
    s.controls.update();
    s.resize();
  };

  // The camera depends on the mode only, so editing never moves the view.
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    s.controls?.dispose();
    s.controls = null;
    const bounds = contentBounds(latest.current.layout);
    const reach = bounds.span * 1.2 + 4;
    s.sun.position.set(bounds.x + reach * 0.45, reach * 1.4, bounds.y + reach * 0.3);
    s.sun.target.position.set(bounds.x, 0, bounds.y);
    const shadow = s.sun.shadow.camera;
    Object.assign(shadow, {
      left: -reach,
      right: reach,
      top: reach,
      bottom: -reach,
      far: reach * 4,
    });
    shadow.updateProjectionMatrix();

    if (props.camera === 'walk') {
      s.camera = s.perspective;
      s.perspective.fov = 68;
      s.perspective.rotation.set(0, 0, 0, 'YXZ');
      const start = freeSpot(bounds.x, bounds.y, obstacles(latest.current.layout));
      s.perspective.position.set(start.x, EYE_HEIGHT, start.y);
      host.current!.dataset.walker = `${start.x.toFixed(2)},${start.y.toFixed(2)}`;
      s.renderer.domElement.focus();
      s.resize();
      return;
    }
    s.camera = props.camera === 'isometric' ? s.ortho : s.perspective;
    s.perspective.fov = 42;
    const controls = new OrbitControls(s.camera, s.renderer.domElement);
    controls.enableDamping = false;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.screenSpacePanning = true;
    if (props.camera === 'isometric') {
      controls.enableRotate = false;
      controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
      controls.touches.ONE = THREE.TOUCH.PAN;
    }
    controls.addEventListener('change', () => stage.current?.render());
    s.controls = controls;
    place('corner');
  }, [props.camera, props.fit]);

  return (
    <div className="hd-3d" ref={host}>
      {props.camera === 'walk' ? (
        <>
          <div className="hd-walkbar">
            <span>W A S D or arrows to walk · Shift to hurry · drag to look</span>
            <button type="button" className="hd-primary" onClick={props.onExitWalk}>
              Exit walkthrough (Esc)
            </button>
          </div>
        </>
      ) : (
        <ViewCube axes={axes} onFace={place} />
      )}
      {lost ? (
        <p className="hd-3d__notice" role="alert">
          The 3D view was interrupted by the graphics system. It will return automatically; if not,
          switch to 2D and back.
        </p>
      ) : null}
    </div>
  );
}
