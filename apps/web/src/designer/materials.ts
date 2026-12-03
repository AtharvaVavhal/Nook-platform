// Materials for the three looks. Textures are painted on a canvas at run time: no image files to download.
import * as THREE from 'three';
import type { Part, Surface } from './geometry';
import { STATE_STYLE, bedState, type BedRecord } from './model';

export type Mode = 'architectural' | 'realistic' | 'occupancy';

const CLAY: Record<Surface, string> = {
  wall: '#ffffff',
  ground: '#cfcbdd',
  floor: '#e9e6f2',
  tile: '#d3dde4',
  wood: '#c9c2d8',
  darkWood: '#8f88a8',
  linen: '#ffffff',
  blanket: '#aca2d0',
  metal: '#77718f',
  glass: '#8fbbe0',
  ceramic: '#ffffff',
  stone: '#b8b2cc',
};

const REAL: Record<Surface, { color: string; roughness: number; metalness?: number }> = {
  wall: { color: '#efe9df', roughness: 0.92 },
  ground: { color: '#c9c5bd', roughness: 1 },
  floor: { color: '#ffffff', roughness: 0.62 },
  tile: { color: '#ffffff', roughness: 0.35 },
  wood: { color: '#ffffff', roughness: 0.55 },
  darkWood: { color: '#6b4a34', roughness: 0.55 },
  linen: { color: '#f7f4ee', roughness: 0.95 },
  blanket: { color: '#41508a', roughness: 0.9 },
  metal: { color: '#8d9096', roughness: 0.32, metalness: 0.85 },
  glass: { color: '#bfe0f2', roughness: 0.05 },
  ceramic: { color: '#fbfbfa', roughness: 0.18 },
  stone: { color: '#b9b4ac', roughness: 0.8 },
};

function painted(draw: (g: CanvasRenderingContext2D, size: number) => void, repeat: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  draw(canvas.getContext('2d')!, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeat, repeat);
  texture.anisotropy = 8;
  return texture;
}

/** Repeatable noise, so a reload looks the same. */
const noise = (i: number) => (Math.sin(i * 127.1) * 43758.5453) % 1;

function planks(g: CanvasRenderingContext2D, size: number, base: [number, number, number]) {
  for (let row = 0; row < 8; row++) {
    const shade = Math.abs(noise(row + 3)) * 18 - 9;
    g.fillStyle = `rgb(${base.map((c) => c + shade).join(',')})`;
    g.fillRect(0, (row * size) / 8, size, size / 8);
    g.fillStyle = 'rgba(70,40,20,0.12)';
    for (let i = 0; i < 6; i++)
      g.fillRect(0, (row * size) / 8 + Math.abs(noise(row * 9 + i)) * (size / 8), size, 1);
    g.fillStyle = 'rgba(50,30,15,0.35)';
    g.fillRect(0, (row * size) / 8, size, 1);
    g.fillRect(Math.abs(noise(row + 11)) * size, (row * size) / 8, 1, size / 8);
  }
}

/** One material per distinct look, shared between meshes and released together. */
export function createMaterials() {
  const cache = new Map<string, THREE.MeshStandardMaterial>();
  const textures: Partial<Record<Surface, THREE.Texture>> = {};
  const texture = (surface: Surface) => {
    if (surface === 'floor')
      return (textures.floor ??= painted((g, s) => planks(g, s, [188, 150, 108]), 2));
    if (surface === 'wood')
      return (textures.wood ??= painted((g, s) => planks(g, s, [168, 122, 82]), 1));
    if (surface === 'tile')
      return (textures.tile ??= painted((g, s) => {
        g.fillStyle = '#dfe7e8';
        g.fillRect(0, 0, s, s);
        g.strokeStyle = '#aebbbd';
        g.lineWidth = 3;
        for (let i = 0; i <= 4; i++) {
          g.strokeRect((i * s) / 4, 0, 0, s);
          g.strokeRect(0, (i * s) / 4, s, 0);
        }
      }, 2));
    return null;
  };

  function get(
    part: Part,
    mode: Mode,
    beds: Map<string, BedRecord>,
    roomState: (roomId: string | null) => string | null,
    selected: boolean,
  ): THREE.MeshStandardMaterial {
    let color: string = mode === 'realistic' ? REAL[part.surface].color : CLAY[part.surface];
    let map: THREE.Texture | null = null;
    // Occupancy colours are an overlay of that view only: furniture keeps its own look elsewhere.
    if (mode === 'occupancy' && part.bedId !== undefined)
      color = STATE_STYLE[bedState(part.bedId ?? undefined, beds)].color;
    else if (mode === 'occupancy' && part.roomId !== undefined)
      color = roomState(part.roomId) ?? color;
    else if (part.color) color = part.color;
    else if (mode === 'realistic') map = texture(part.surface);
    const key = [mode, part.surface, color, Boolean(map), selected].join('|');
    let material = cache.get(key);
    if (!material) {
      const glass = part.surface === 'glass';
      material = new THREE.MeshStandardMaterial({
        color,
        map,
        roughness: mode === 'realistic' ? REAL[part.surface].roughness : 0.95,
        metalness: mode === 'realistic' ? (REAL[part.surface].metalness ?? 0) : 0,
        transparent: glass,
        opacity: glass ? 0.32 : 1,
        emissive: selected ? '#5b3fe0' : '#000000',
        emissiveIntensity: selected ? 0.55 : 0,
      });
      cache.set(key, material);
    }
    return material;
  }

  return {
    get,
    dispose() {
      cache.forEach((m) => m.dispose());
      cache.clear();
      Object.values(textures).forEach((t) => t.dispose());
    },
  };
}
