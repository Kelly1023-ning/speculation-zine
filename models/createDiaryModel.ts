import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type ProceduralModelOptions = {
  wireframe?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  textureSize?: number;
  textureAnisotropy?: number;
  qualityPriority?: 'reference-fidelity' | 'balanced';
};

export type ProceduralModelRuntime = {
  nodes: Record<string, THREE.Object3D>;
  meshes: Record<string, THREE.Mesh>;
  sockets: Record<string, THREE.Object3D>;
  colliders: Record<string, unknown>;
  destructionGroups: Record<string, THREE.Object3D[]>;
};

type SculptMaterialSpec = Record<string, any>;

// bevelEnabled defaults to true on THREE.ExtrudeGeometry and rounds every
// corner — sharp/pointed profiles (blades, fork tines, spikes) need
// bevelEnabled: false plus lineTo()-only path segments near the tip, since a
// curve command cannot produce a true converging point.
function buildExtrudeShape(points: [number, number][], holes?: [number, number][][]): THREE.Shape {
  const shape = new THREE.Shape();
  if (points.length > 0) {
    shape.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i += 1) {
      shape.lineTo(points[i][0], points[i][1]);
    }
  }
  // Cutouts (e.g. an oval wire-cutter hole) as THREE.Path added to shape.holes —
  // dep-free boolean subtraction via the tessellator, no CSG library needed.
  for (const loop of holes ?? []) {
    if (loop.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(loop[0][0], loop[0][1]);
    for (let i = 1; i < loop.length; i += 1) path.lineTo(loop[i][0], loop[i][1]);
    path.closePath();
    shape.holes.push(path);
  }
  return shape;
}

// Build an N-gon oval loop (for hole authoring from a compact {cx,cy,rx,ry} descriptor).
function ovalLoop(cx: number, cy: number, rx: number, ry: number, seg = 24): [number, number][] {
  const loop: [number, number][] = [];
  for (let i = 0; i < seg; i += 1) {
    const a = (i / seg) * Math.PI * 2;
    loop.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return loop;
}

function buildExtrudeGeometry(profile: { points: [number, number][]; depth: number; holes?: [number, number][][]; ovalHoles?: { cx: number; cy: number; rx: number; ry: number }[] }): THREE.ExtrudeGeometry {
  const holes = [...(profile.holes ?? []), ...((profile.ovalHoles ?? []).map((o) => ovalLoop(o.cx, o.cy, o.rx, o.ry)))];
  const shape = buildExtrudeShape(profile.points, holes);
  return new THREE.ExtrudeGeometry(shape, {
    depth: profile.depth,
    bevelEnabled: false,
    steps: 1,
  });
}

function buildTubeGeometry(
  path: { points: [number, number, number][]; radius?: number; radialSegments?: number; closed?: boolean },
): THREE.TubeGeometry {
  const vectors = path.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(vectors, path.closed ?? false);
  const tubularSegments = Math.max(8, path.points.length * 6);
  const g = new THREE.TubeGeometry(curve, tubularSegments, path.radius ?? 0.05, path.radialSegments ?? 8, path.closed ?? false);
  if (path.closed) return g;
  const p=Array.from(g.attributes.position.array),n=Array.from(g.attributes.normal.array),uv=Array.from(g.attributes.uv.array),ix=Array.from(g.index!.array),radial=path.radialSegments??8;
  for(const end of [0,1]){
    const center=curve.getPointAt(end),tangent=curve.getTangentAt(end).multiplyScalar(end===0?-1:1),ci=p.length/3;
    p.push(center.x,center.y,center.z);n.push(tangent.x,tangent.y,tangent.z);uv.push(.5,.5);
    const offset=end===0?0:tubularSegments*(radial+1);
    for(let j=0;j<radial;j++)if(end===0)ix.push(ci,offset+j+1,offset+j);else ix.push(ci,offset+j,offset+j+1);
  }
  g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(n,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setIndex(ix);return g;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function readLayerNumber(value: unknown, keys: string[], fallback: number): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of keys) {
      if (typeof record[key] === 'number') return record[key] as number;
    }
  }
  return fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = /^#[0-9a-f]{3}$/i.test(hex)
    ? '#' + hex.slice(1).split('').map((part) => part + part).join('')
    : hex;
  const value = /^#[0-9a-f]{6}$/i.test(normalized) ? Number.parseInt(normalized.slice(1), 16) : 0x8a7a5f;
  return [clampAlbedoChannel((value >> 16) & 255), clampAlbedoChannel((value >> 8) & 255), clampAlbedoChannel(value & 255)];
}

function materialPalette(spec: SculptMaterialSpec): string[] {
  const palette = spec.colorVariation?.palette;
  if (Array.isArray(palette) && palette.length > 0) return palette.filter((value) => typeof value === 'string');
  const secondary = spec.albedo?.secondary;
  const colors = [spec.baseColor ?? spec.color ?? spec.albedo?.dominant, ...(Array.isArray(secondary) ? secondary : [])];
  return colors.filter((value): value is string => typeof value === 'string' && value.startsWith('#'));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampAlbedoChannel(value: number): number {
  return Math.max(30, Math.min(240, Math.round(value)));
}

function clampPbrF0(value: number): number {
  return Math.max(0.02, Math.min(1, value));
}

function clampPbrIor(value: number): number {
  return Math.max(1, Math.min(2.5, value));
}

function clampPbrMetalness(value: number): number {
  return value >= 0.5 ? 1 : 0;
}

function clampedAlbedoColor(spec: SculptMaterialSpec): THREE.Color {
  const source = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  // setStyle with an explicit SRGBColorSpace, NOT the numeric constructor.
  //
  // `new THREE.Color(r, g, b)` treats its arguments as LINEAR working-space components,
  // while an authored `baseColor` hex is sRGB. Feeding one to the other skipped the
  // transfer function and lifted every dark albedo: #2e2a28, authored as a near-black
  // vinyl, rendered at roughly sRGB 0.46 — a mid grey. The error is largest exactly where
  // it matters most, because the transfer curve is steepest near black.
  return new THREE.Color().setStyle(source, THREE.SRGBColorSpace);
}

function smoothCurve(value: number): number {
  return value * value * (3 - 2 * value);
}

function periodicHash(x: number, y: number, seed: number, periodX: number, periodY: number): number {
  const wrappedX = ((x % periodX) + periodX) % periodX;
  const wrappedY = ((y % periodY) + periodY) % periodY;
  let value = Math.imul(wrappedX + seed * 17, 374761393) ^ Math.imul(wrappedY + seed * 31, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise(u: number, v: number, seed: number, periodX: number, periodY: number): number {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smoothCurve(x - x0);
  const ty = smoothCurve(y - y0);
  const a = periodicHash(x0, y0, seed, periodX, periodY);
  const b = periodicHash(x0 + 1, y0, seed, periodX, periodY);
  const c = periodicHash(x0, y0 + 1, seed, periodX, periodY);
  const d = periodicHash(x0 + 1, y0 + 1, seed, periodX, periodY);
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(a, b, tx), THREE.MathUtils.lerp(c, d, tx), ty);
}

type SurfaceBand = {
  frequency: number;
  amplitude: number;
  stretchX: number;
  stretchY: number;
  ridge: boolean;
};

function surfaceBands(spec: SculptMaterialSpec): SurfaceBand[] {
  const source = Array.isArray(spec.surfaceFrequencyBands) ? spec.surfaceFrequencyBands : [];
  const parsed = source.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const band = item as Record<string, unknown>;
    const frequency = typeof band.frequency === 'number' ? band.frequency : 0;
    const amplitude = typeof band.amplitude === 'number' ? band.amplitude : 0;
    if (frequency <= 0 || amplitude <= 0) return [];
    const stretch = Array.isArray(band.stretch) ? band.stretch : [1, 1];
    const description = `${String(band.pattern ?? '')} ${String(band.role ?? '')}`.toLowerCase();
    return [{
      frequency,
      amplitude,
      stretchX: typeof stretch[0] === 'number' ? Math.max(0.1, stretch[0]) : 1,
      stretchY: typeof stretch[1] === 'number' ? Math.max(0.1, stretch[1]) : 1,
      ridge: /(ridge|groove|grain|fiber|striated|crack)/.test(description),
    }];
  });
  return parsed.length > 0 ? parsed : [
    { frequency: 2, amplitude: 0.42, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 12, amplitude: 0.22, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 56, amplitude: 0.08, stretchX: 1, stretchY: 1, ridge: false },
  ];
}

function sampleSurface(u: number, v: number, bands: SurfaceBand[], seed: number): number {
  let value = 0;
  let weight = 0;
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index];
    const periodX = Math.max(1, Math.round(band.frequency * band.stretchX));
    const periodY = Math.max(1, Math.round(band.frequency * band.stretchY));
    let sample = periodicValueNoise(u, v, seed + index * 1013, periodX, periodY);
    if (band.ridge) sample = 1 - Math.abs(sample * 2 - 1);
    value += sample * band.amplitude;
    weight += band.amplitude;
  }
  return weight > 0 ? clamp01(value / weight) : 0.5;
}

function mixPalette(colors: [number, number, number][], value: number): [number, number, number] {
  if (colors.length === 1) return colors[0];
  const scaled = clamp01(value) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(scaled));
  const mix = scaled - index;
  const a = colors[index];
  const b = colors[index + 1];
  return [
    Math.round(THREE.MathUtils.lerp(a[0], b[0], mix)),
    Math.round(THREE.MathUtils.lerp(a[1], b[1], mix)),
    Math.round(THREE.MathUtils.lerp(a[2], b[2], mix)),
  ];
}

type ColorGradientStop = { offset: number; color: string };
type ColorGradientSpec = {
  type: 'linear' | 'radial';
  axis: [number, number];
  stops: ColorGradientStop[];
};

function parseRgba(value: string): [number, number, number] {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(value);
  if (!match) return [138, 122, 95];
  return [clampAlbedoChannel(Number(match[1])), clampAlbedoChannel(Number(match[2])), clampAlbedoChannel(Number(match[3]))];
}

// Analytical per-pixel gradient sample. The extraction schema's colorGradient carries
// exact rgba(...) stop colors (see extract_part_color_recipe.py), so this samples the
// same trend directly in JS math rather than round-tripping through a Canvas 2D
// createLinearGradient/createRadialGradient object — same visual result, and it composes
// directly with the existing noise/height-correlated colorVariation blend below.
function sampleColorGradient(gradient: ColorGradientSpec, u: number, v: number): [number, number, number] {
  const stops = gradient.stops.length >= 2 ? gradient.stops : [{ offset: 0, color: 'rgba(138,122,95,1)' }, { offset: 1, color: 'rgba(138,122,95,1)' }];
  let t: number;
  if (gradient.type === 'radial') {
    const [cx, cy] = gradient.axis;
    const dx = u - cx;
    const dy = v - cy;
    const maxRadius = Math.max(0.001, Math.hypot(Math.max(cx, 1 - cx), Math.max(cy, 1 - cy)));
    t = clamp01(Math.hypot(dx, dy) / maxRadius);
  } else {
    const [ax, ay] = gradient.axis;
    const projection = (u - 0.5) * ax + (v - 0.5) * ay;
    const maxProjection = 0.5 * (Math.abs(ax) + Math.abs(ay)) || 0.5;
    t = clamp01(projection / maxProjection + 0.5);
  }
  const scaled = t * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.max(0, Math.floor(scaled)));
  const mix = scaled - index;
  const a = parseRgba(stops[index].color);
  const b = parseRgba(stops[index + 1].color);
  return [
    THREE.MathUtils.lerp(a[0], b[0], mix),
    THREE.MathUtils.lerp(a[1], b[1], mix),
    THREE.MathUtils.lerp(a[2], b[2], mix),
  ];
}

function writePixel(data: Uint8ClampedArray, offset: number, red: number, green: number, blue: number): void {
  data[offset] = Math.max(0, Math.min(255, Math.round(red)));
  data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
  data[offset + 2] = Math.max(0, Math.min(255, Math.round(blue)));
  data[offset + 3] = 255;
}

function makeCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function createMapTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [2, 2];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 2,
    typeof repeat[1] === 'number' ? repeat[1] : 2,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

type ProceduralTextureSet = {
  albedo: THREE.Texture;
  roughness: THREE.Texture;
  height: THREE.Texture;
  normal: THREE.Texture;
  ao: THREE.Texture;
  source: 'reference-pixel-extraction' | 'procedural';
};

function referenceMapUrl(spec: SculptMaterialSpec, channel: string): string | null {
  const reference = spec.referencePbr;
  if (!reference || typeof reference !== 'object') return null;
  if (reference.usable === false) return null;
  const confidence = typeof reference.confidence === 'number'
    ? reference.confidence
    : (typeof reference.estimatedFidelity === 'number' ? reference.estimatedFidelity : 0);
  const threshold = typeof reference.targetThreshold === 'number' ? reference.targetThreshold : 0.7;
  if (confidence < threshold) return null;
  const maps = reference.maps;
  if (!maps || typeof maps !== 'object') return null;
  const map = (maps as Record<string, unknown>)[channel];
  if (!map || typeof map !== 'object') return null;
  const record = map as Record<string, unknown>;
  const url = typeof record.url === 'string' && record.url.trim() ? record.url : record.path;
  return typeof url === 'string' && url.trim() ? url : null;
}

function createLoadedMapTexture(
  url: string,
  colorSpace: THREE.ColorSpace,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): THREE.Texture {
  const texture = new THREE.TextureLoader().load(url);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [1, 1];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 1,
    typeof repeat[1] === 'number' ? repeat[1] : 1,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

function makeReferenceTextureSet(spec: SculptMaterialSpec, options: ProceduralModelOptions): ProceduralTextureSet | null {
  const albedo = referenceMapUrl(spec, 'albedo');
  const roughness = referenceMapUrl(spec, 'roughness');
  const height = referenceMapUrl(spec, 'height');
  const normal = referenceMapUrl(spec, 'normal');
  const ao = referenceMapUrl(spec, 'ao');
  if (!albedo || !roughness || !height || !normal || !ao) return null;
  return {
    albedo: createLoadedMapTexture(albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createLoadedMapTexture(roughness, THREE.NoColorSpace, spec, options),
    height: createLoadedMapTexture(height, THREE.NoColorSpace, spec, options),
    normal: createLoadedMapTexture(normal, THREE.NoColorSpace, spec, options),
    ao: createLoadedMapTexture(ao, THREE.NoColorSpace, spec, options),
    source: 'reference-pixel-extraction',
  };
}

function makeProceduralTextureSet(
  id: string,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): ProceduralTextureSet | null {
  if (typeof document === 'undefined') return null;
  const qualityFirst = (options.qualityPriority ?? 'reference-fidelity') === 'reference-fidelity';
  const requested = options.textureSize ?? spec.textureResolution;
  const requestedSize = typeof requested === 'number' && Number.isFinite(requested)
    ? requested
    : (qualityFirst ? 1024 : 512);
  const size = Math.max(256, Math.min(2048, 2 ** Math.round(Math.log2(requestedSize))));
  const canvases = {
    albedo: makeCanvas(size),
    roughness: makeCanvas(size),
    height: makeCanvas(size),
    normal: makeCanvas(size),
    ao: makeCanvas(size),
  };
  const contexts = {
    albedo: canvases.albedo.getContext('2d'),
    roughness: canvases.roughness.getContext('2d'),
    height: canvases.height.getContext('2d'),
    normal: canvases.normal.getContext('2d'),
    ao: canvases.ao.getContext('2d'),
  };
  if (!contexts.albedo || !contexts.roughness || !contexts.height || !contexts.normal || !contexts.ao) return null;
  const images = {
    albedo: contexts.albedo.createImageData(size, size),
    roughness: contexts.roughness.createImageData(size, size),
    height: contexts.height.createImageData(size, size),
    normal: contexts.normal.createImageData(size, size),
    ao: contexts.ao.createImageData(size, size),
  };
  const seed = hashString(id);
  const bands = surfaceBands(spec);
  const heightField = new Float32Array(size * size);
  const roughnessField = new Float32Array(size * size);
  const palette = materialPalette(spec);
  const fallback = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  const colors = (palette.length >= 2 ? palette : [fallback, '#6E614B', '#A08F70']).map(hexToRgb);
  const baseRoughness = clamp01(readLayerNumber(spec.roughness, ['base'], 0.76));
  const roughnessVariation = clamp01(readLayerNumber(spec.roughness, ['variation'], 0.18));
  const colorAmplitude = clamp01(readLayerNumber(spec.colorVariation, ['amplitude', 'variation'], 0.18));
  const heightCorrelation = clamp01(readLayerNumber(spec.colorVariation, ['heightCorrelation'], 0.3));
  const colorGradient: ColorGradientSpec | undefined = spec.colorGradient;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const index = y * size + x;
      const height = sampleSurface(u, v, bands, seed + 101);
      const roughNoise = sampleSurface(u, v, bands, seed + 7001);
      const colorNoise = sampleSurface(u, v, bands, seed + 15013);
      heightField[index] = height;
      roughnessField[index] = clamp01(baseRoughness + (roughNoise - 0.5) * roughnessVariation * 2);
      let color: [number, number, number];
      if (colorGradient) {
        // Evidence-derived spatial gradient (Plan 1.3 Workstream C) takes priority
        // over the noise-based palette blend below — it is a measured trend, not a guess.
        color = sampleColorGradient(colorGradient, u, v);
      } else {
        const paletteValue = clamp01(
          0.5 + (colorNoise - 0.5) * colorAmplitude * 2 + (height - 0.5) * heightCorrelation
        );
        color = mixPalette(colors, paletteValue);
      }
      writePixel(images.albedo.data, index * 4, color[0], color[1], color[2]);
    }
  }
  const normalStrength = Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35));
  const aoStrength = clamp01(readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35));
  for (let y = 0; y < size; y += 1) {
    const up = ((y - 1 + size) % size) * size;
    const down = ((y + 1) % size) * size;
    for (let x = 0; x < size; x += 1) {
      const left = (x - 1 + size) % size;
      const right = (x + 1) % size;
      const index = y * size + x;
      const center = heightField[index];
      const dx = (heightField[y * size + right] - heightField[y * size + left]) * normalStrength * 6;
      const dy = (heightField[down + x] - heightField[up + x]) * normalStrength * 6;
      const inverseLength = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const normalX = -dx * inverseLength;
      const normalY = -dy * inverseLength;
      const normalZ = inverseLength;
      const neighborAverage = (
        heightField[y * size + left] + heightField[y * size + right]
        + heightField[up + x] + heightField[down + x]
      ) * 0.25;
      const cavity = Math.max(0, neighborAverage - center);
      const ao = clamp01(1 - aoStrength * (cavity * 12 + (1 - center) * 0.16));
      const offset = index * 4;
      const heightByte = center * 255;
      const roughnessByte = roughnessField[index] * 255;
      writePixel(images.height.data, offset, heightByte, heightByte, heightByte);
      writePixel(images.roughness.data, offset, roughnessByte, roughnessByte, roughnessByte);
      writePixel(
        images.normal.data, offset,
        (normalX * 0.5 + 0.5) * 255,
        (normalY * 0.5 + 0.5) * 255,
        (normalZ * 0.5 + 0.5) * 255,
      );
      writePixel(images.ao.data, offset, ao * 255, ao * 255, ao * 255);
    }
  }
  contexts.albedo.putImageData(images.albedo, 0, 0);
  contexts.roughness.putImageData(images.roughness, 0, 0);
  contexts.height.putImageData(images.height, 0, 0);
  contexts.normal.putImageData(images.normal, 0, 0);
  contexts.ao.putImageData(images.ao, 0, 0);
  return {
    albedo: createMapTexture(canvases.albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createMapTexture(canvases.roughness, THREE.NoColorSpace, spec, options),
    height: createMapTexture(canvases.height, THREE.NoColorSpace, spec, options),
    normal: createMapTexture(canvases.normal, THREE.NoColorSpace, spec, options),
    ao: createMapTexture(canvases.ao, THREE.NoColorSpace, spec, options),
    source: 'procedural',
  };
}

function createSculptMaterial(id: string, spec: SculptMaterialSpec, options: ProceduralModelOptions, denseComponent = false): THREE.MeshPhysicalMaterial {
  // A material that declares -- with evidence -- that its subject carries no texture
  // detail gets NO texture set. Synthesising one anyway is not a harmless default: the
  // branch below then forces color to white and roughness to 1 and reads both from the
  // generated maps, so the authored albedo and the reference-derived roughness are both
  // discarded, and the model gains mottling the reference does not have. Measured on the
  // tuxedo cat, whose black fur rendered as speckled grey-and-white from a palette that
  // only ever described two flat regions.
  const textureless = (spec.textureless as { declared?: boolean } | undefined)?.declared === true;
  const textures = textureless
    ? null
    : makeReferenceTextureSet(spec, options) ?? makeProceduralTextureSet(id, spec, options);
  const material = new THREE.MeshPhysicalMaterial({
    color: textures ? 0xffffff : clampedAlbedoColor(spec),
    roughness: textures ? 1 : clamp01(readLayerNumber(spec.roughness, ['base'], 0.76)),
    metalness: clampPbrMetalness(readLayerNumber(spec.metalness, ['base'], 0.0)),
    clearcoat: clamp01(readLayerNumber(spec.clearcoat, ['base', 'amount'], 0)),
    clearcoatRoughness: clamp01(readLayerNumber(spec.clearcoatRoughness, ['base'], 0.25)),
    transmission: clamp01(readLayerNumber(spec.transmission, ['base', 'amount'], 0)),
    ior: clampPbrIor(readLayerNumber(spec.ior, ['base', 'value'], 1.5)),
    thickness: Math.max(0, readLayerNumber(spec.thickness, ['base', 'amount'], 0)),
    attenuationDistance: Math.max(0.001, readLayerNumber(spec.attenuationDistance, ['base', 'value'], Infinity)),
    attenuationColor: new THREE.Color(typeof spec.attenuationColor === 'string' ? spec.attenuationColor : '#ffffff'),
    sheen: clamp01(readLayerNumber(spec.sheen, ['base', 'amount'], 0)),
    sheenColor: new THREE.Color(typeof spec.sheenColor === 'string' ? spec.sheenColor : '#ffffff'),
    sheenRoughness: clamp01(readLayerNumber(spec.sheenRoughness, ['base'], 1.0)),
    iridescence: clamp01(readLayerNumber(spec.iridescence, ['base', 'amount'], 0)),
    iridescenceIOR: clampPbrIor(readLayerNumber(spec.iridescenceIOR, ['base', 'value'], 1.3)),
    anisotropy: clamp01(readLayerNumber(spec.anisotropy, ['base', 'amount'], 0)),
    anisotropyRotation: readLayerNumber(spec.anisotropy, ['rotation'], 0),
    specularIntensity: clampPbrF0(readLayerNumber(spec.specularF0 ?? spec.f0 ?? spec.specularIntensity, ['base', 'value'], 1.0)),
    specularColor: new THREE.Color(typeof spec.specularColor === 'string' ? spec.specularColor : '#ffffff'),
    emissive: new THREE.Color(typeof spec.emissive === 'string' ? spec.emissive : '#000000'),
    emissiveIntensity: Math.max(0, readLayerNumber(spec.emissiveIntensity, ['base'], 1.0)),
    opacity: clamp01(readLayerNumber(spec.opacity, ['base'], 1)),
    transparent: readLayerNumber(spec.transmission, ['base', 'amount'], 0) > 0 || readLayerNumber(spec.opacity, ['base'], 1) < 1,
    alphaTest: Math.max(0, readLayerNumber(spec.alpha, ['cutoff', 'alphaTest'], 0)),
    wireframe: options.wireframe ?? false,
    side: spec.doubleSided === true ? THREE.DoubleSide : THREE.FrontSide,
    flatShading: spec.flatShading === true,
  });
  if (textures) {
    material.map = textures.albedo;
    material.roughnessMap = textures.roughness;
    material.normalMap = textures.normal;
    material.normalScale.setScalar(Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35)));
    material.aoMap = textures.ao;
    material.aoMap.channel = 0;
    material.aoMapIntensity = readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35);
    const denseMesh = denseComponent || spec.denseMesh === true || spec.geometryDensity === 'dense' || spec.topologyClass === 'dense';
    const bumpScale = Math.max(0, readLayerNumber(spec.bump, ['amplitude', 'strength'], 0));
    const effectiveBumpScale = denseMesh ? Math.max(0.05, bumpScale) : bumpScale;
    if (effectiveBumpScale > 0) {
      material.bumpMap = textures.height;
      material.bumpScale = effectiveBumpScale;
    }
    const displacementScale = Math.max(0, readLayerNumber(spec.displacement, ['amplitude', 'strength'], 0));
    const effectiveDisplacementScale = denseMesh ? Math.max(0.005, displacementScale) : displacementScale;
    if (effectiveDisplacementScale > 0) {
      material.displacementMap = textures.height;
      material.displacementScale = effectiveDisplacementScale;
      material.displacementBias = -effectiveDisplacementScale * 0.5;
    }
  }
  material.envMapIntensity = readLayerNumber(spec, ['envMapIntensity'], 0.8);
  material.userData.sculptMaterial = spec;
  material.userData.proceduralMapsIndependent = true;
  material.userData.pbrConstraints = { albedoRange: [30, 240], binaryMetalness: true, f0Range: [0.02, 1], iorRange: [1, 2.5] };
  material.userData.pbrTextureSource = textures?.source ?? 'flat-fallback';
  material.userData.referencePbr = spec.referencePbr ?? null;
  material.userData.referenceMaterialId = spec.referenceMaterialId ?? spec.materialReference?.profileId ?? null;
  material.userData.materialEvidence = spec.materialEvidence ?? null;
  material.userData.validationViews = spec.materialReference?.validationViews ?? [];
  material.needsUpdate = true;
  return material;
}

type AttachmentEndpoint = {
  start: THREE.Vector3;
  midpoint: THREE.Vector3;
  quaternion: THREE.Quaternion;
  length: number;
  baseRadius: number;
  endRadius: number;
};

function readVector3(value: unknown, fallback: [number, number, number]): THREE.Vector3 {
  if (Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')) {
    return new THREE.Vector3(value[0], value[1], value[2]);
  }
  return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function makeAttachmentEndpoint(attachment: unknown): AttachmentEndpoint | null {
  if (!attachment || typeof attachment !== 'object') return null;
  const record = attachment as Record<string, unknown>;
  if (record.contactType === "overlap") return null;
  const start = readVector3(record.localStart, [0, 0, 0]);
  const end = readVector3(record.localEnd, [0, 1, 0]);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (length <= 0.0001) return null;
  const direction = delta.clone().normalize();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  const baseRadius = Math.max(0.005, readNumber(record.baseRadius, 0.06));
  const endRadius = Math.max(0.003, readNumber(record.endRadius, baseRadius * 0.55));
  return {
    start,
    midpoint: delta.multiplyScalar(0.5),
    quaternion,
    length,
    baseRadius,
    endRadius,
  };
}

// Generated from ObjectSculptSpec target: Layered closed scrapbook
// Sculpt build pass: blockout
// This factory is intentionally pass-gated. Finish browser screenshot review before unlocking deeper passes.
export function createLayeredClosedScrapbookModel(options: ProceduralModelOptions = {}): THREE.Group {
  const root = new THREE.Group();
  root.name = "Layered closed scrapbook";
  root.userData.reconstructionEvidence = {"itemFamily": null, "subtype": null, "componentAdapter": null, "route": null, "exactnessTier": null, "referenceCamera": {"solved": false, "fovDegrees": 40.0, "aspect": 1.0, "orientation": {"yaw": 0, "pitch": 0, "roll": 0}, "positionHint": [0, 0, 3], "note": "Reference is used for structural qualities, not an exact camera/blue cover reconstruction. Main project view is fixed front-overhead.", "projection": "orthographic"}, "approximationNotes": []};
  root.userData.materialPipeline = {};
  root.userData.materialReferenceRegistry = null;

  const materialMap: Record<string, THREE.Material> = {};
  materialMap["board"] = createSculptMaterial(
    "board",
    {"id": "board", "name": "board", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#8F6570", "color": "#8F6570", "albedo": {"dominant": "#EBC8C4", "secondary": ["#E7C3C0", "#E9C5C2", "#EDCBC7"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_albedo.png", "url": "board_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#EBC8C4", "#E7C3C0", "#E9C5C2", "#EDCBC7", "#E4BFBD"], "pattern": "reference-derived pixel palette", "amplitude": 0.08, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.308, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.257, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.116, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.704, "variation": 0.05, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_roughness.png", "url": "board_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": {"base": 0, "variation": 0.0}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.186, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_normal.png", "url": "board_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_height.png", "url": "board_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.011, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_height.png", "url": "board_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_ao.png", "url": "board_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "board-edge", "region": "edge", "roughnessDelta": 0.04, "description": "Small local roughness increase on exposed edges", "evidenceRefs": ["full-object"]}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Inferred blockout material only. No final source-measured PBR claims.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-crops/board.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_albedo.png", "url": "board_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_roughness.png", "url": "board_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_height.png", "url": "board_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_normal.png", "url": "board_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/board/board_ao.png", "url": "board_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 1300, "sourceHeight": 1300, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 1300, "height": 1300}, "mask": {"backgroundColor": "#E7C2C0", "backgroundNoise": 7.071, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.3475}, "mapStats": {"valueRange": 0.08, "heightP90Gradient": 0.0254, "roughnessBase": 0.704, "roughnessVariation": 0.05, "normalStrength": 0.186, "blurRadius": 21}, "palette": ["#EBC8C4", "#E7C3C0", "#E9C5C2", "#EDCBC7", "#E4BFBD"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped", "low value range weakens height/roughness inference"]}},
    options
  );
  materialMap["paper"] = createSculptMaterial(
    "paper",
    {"id": "paper", "name": "paper", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#E4D6BF", "color": "#E4D6BF", "albedo": {"dominant": "#EAD9C3", "secondary": ["#E6D4BB", "#E0CAA9", "#D6B789"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_albedo.png", "url": "paper_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#EAD9C3", "#E6D4BB", "#E0CAA9", "#D6B789", "#F9F5F1"], "pattern": "reference-derived pixel palette", "amplitude": 0.08, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.319, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.213, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.091, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.05, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_roughness.png", "url": "paper_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": {"base": 0, "variation": 0.0}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.174, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_normal.png", "url": "paper_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_height.png", "url": "paper_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.01, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_height.png", "url": "paper_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_ao.png", "url": "paper_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "paper-edge", "region": "edge", "roughnessDelta": 0.04, "description": "Small local roughness increase on exposed edges", "evidenceRefs": ["full-object"]}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Inferred blockout material only. No final source-measured PBR claims.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-crops/paper.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.796, "estimatedFidelity": 0.796, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_albedo.png", "url": "paper_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_roughness.png", "url": "paper_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_height.png", "url": "paper_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_normal.png", "url": "paper_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/paper/paper_ao.png", "url": "paper_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 620, "sourceHeight": 160, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 620, "height": 160}, "mask": {"backgroundColor": "#EDDDCB", "backgroundNoise": 15.166, "transparentPixelFraction": 0.0093, "foregroundCoverage": 0.1006}, "mapStats": {"valueRange": 0.1124, "heightP90Gradient": 0.01505, "roughnessBase": 0.681, "roughnessVariation": 0.05, "normalStrength": 0.174, "blurRadius": 21}, "palette": ["#EAD9C3", "#E6D4BB", "#E0CAA9", "#D6B789", "#F9F5F1"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped", "low value range weakens height/roughness inference"]}},
    options
  );
  materialMap["print"] = createSculptMaterial(
    "print",
    {"id": "print", "name": "print", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#D8C8C6", "color": "#D8C8C6", "albedo": {"dominant": "#BBA3A7", "secondary": ["#AF979C", "#DED2DB", "#C5A4C0"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_albedo.png", "url": "print_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#BBA3A7", "#AF979C", "#DED2DB", "#C5A4C0", "#E8DCE4"], "pattern": "reference-derived pixel palette", "amplitude": 0.121, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.381, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.193, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.079, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.68, "variation": 0.05, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_roughness.png", "url": "print_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": {"base": 0, "variation": 0.0}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.168, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_normal.png", "url": "print_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_height.png", "url": "print_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.01, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_height.png", "url": "print_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_ao.png", "url": "print_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "print-edge", "region": "edge", "roughnessDelta": 0.04, "description": "Small local roughness increase on exposed edges", "evidenceRefs": ["full-object"]}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Inferred blockout material only. No final source-measured PBR claims.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-crops/print.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.786, "estimatedFidelity": 0.786, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_albedo.png", "url": "print_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_roughness.png", "url": "print_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_height.png", "url": "print_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_normal.png", "url": "print_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/print/print_ao.png", "url": "print_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 22, "sourceHeight": 60, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 22, "height": 60}, "mask": {"backgroundColor": "#CFB3C6", "backgroundNoise": 13.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.1462}, "mapStats": {"valueRange": 0.2881, "heightP90Gradient": 0.01017, "roughnessBase": 0.68, "roughnessVariation": 0.05, "normalStrength": 0.168, "blurRadius": 21}, "palette": ["#BBA3A7", "#AF979C", "#DED2DB", "#C5A4C0", "#E8DCE4"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );
  materialMap["metal"] = createSculptMaterial(
    "metal",
    {"id": "metal", "name": "metal", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#A3A19C", "color": "#A3A19C", "albedo": {"dominant": "#CACACA", "secondary": ["#BEBEBE", "#ACACAC", "#8F8F8F"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_albedo.png", "url": "metal_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}}, "colorVariation": {"palette": ["#CACACA", "#BEBEBE", "#ACACAC", "#8F8F8F", "#5E5E5E"], "pattern": "reference-derived pixel palette", "amplitude": 0.17, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.421, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.316, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.687, "variation": 0.079, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_roughness.png", "url": "metal_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": {"base": 0.7, "variation": 0.0}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.203, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_normal.png", "url": "metal_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_height.png", "url": "metal_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.018, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_height.png", "url": "metal_height.png", "channel": "height", "source": "reference-pixel-extraction"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_ao.png", "url": "metal_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "metal-edge", "region": "edge", "roughnessDelta": 0.04, "description": "Small local roughness increase on exposed edges", "evidenceRefs": ["full-object"]}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Inferred blockout material only. No final source-measured PBR claims.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-crops/metal.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_albedo.png", "url": "metal_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_roughness.png", "url": "metal_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_height.png", "url": "metal_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_normal.png", "url": "metal_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/kelly_m/Documents/Codex/2026-11-24/referenced-chatgpt-conversation-this-is-an/work/diary/material-evidence/metal/metal_ao.png", "url": "metal_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 58, "sourceHeight": 189, "mapSize": 1024, "cropBBoxPixels": {"x": 21, "y": 0, "width": 37, "height": 189}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 34.641, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.1713}, "mapStats": {"valueRange": 0.4039, "heightP90Gradient": 0.03959, "roughnessBase": 0.687, "roughnessVariation": 0.079, "normalStrength": 0.203, "blurRadius": 21}, "palette": ["#CACACA", "#BEBEBE", "#ACACAC", "#8F8F8F", "#5E5E5E"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );

  const nodes: Record<string, THREE.Object3D> = { root };
  const meshes: Record<string, THREE.Mesh> = {};
  const sockets: Record<string, THREE.Object3D> = {};
  const colliders: Record<string, unknown> = {};
  const destructionGroups: Record<string, THREE.Object3D[]> = {};

  const endpoint_root_0 = makeAttachmentEndpoint(null);
  const node_root_0 = new THREE.Group();
  node_root_0.name = "Rear cover board__pivot";
  node_root_0.scale.set(1, 1, 1);
  if (endpoint_root_0) {
    node_root_0.position.copy(endpoint_root_0.start);
    node_root_0.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_root_0.position.set(0.0, 0.0, 0.0);
    node_root_0.rotation.set(0.0, 0.0, 0.0);
  }
  node_root_0.userData.sculptComponent = {"id": "root", "name": "Rear cover board", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.5, 0.7068000000000001], [0.498807, 0.72056968], [0.495311, 0.7333999999999999], [0.489749, 0.74441848], [0.4825, 0.75287272], [0.474059, 0.75818664], [0.465, 0.76], [-0.465, 0.76], [-0.474059, 0.75818664], [-0.4825, 0.75287272], [-0.489749, 0.74441848], [-0.495311, 0.7333999999999999], [-0.498807, 0.72056968], [-0.5, 0.7068000000000001], [-0.5, -0.7068000000000001], [-0.498807, -0.72056968], [-0.495311, -0.7333999999999999], [-0.489749, -0.74441848], [-0.4825, -0.75287272], [-0.474059, -0.75818664], [-0.465, -0.76], [0.465, -0.76], [0.474059, -0.75818664], [0.4825, -0.75287272], [0.489749, -0.74441848], [0.495311, -0.7333999999999999], [0.498807, -0.72056968], [0.5, -0.7068000000000001]], "depth": 0.014}}, "parent": null, "attachment": null, "dimensions": {"width": 1, "height": 1.52, "depth": 0.014, "units": "relative", "confidence": 0.7}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "page-block-socket", "name": "page-block-socket", "position": [0.005, 0, 0.012], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "front-cover-socket", "name": "front-cover-socket", "position": [0, 0, 0.058], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "spine-socket", "name": "spine-socket", "position": [-0.486, 0, 0.002], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "board", "materialLayers": ["board"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 101, 112, 1)", "secondaryAlbedo": "rgba(143, 101, 112, 1)", "materialClass": "fabric", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_root_0.userData.actionProfile = {"animationRole": "root", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "page-block-socket", "name": "page-block-socket", "position": [0.005, 0, 0.012], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "front-cover-socket", "name": "front-cover-socket", "position": [0, 0, 0.058], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "spine-socket", "name": "spine-socket", "position": [-0.486, 0, 0.002], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["root"] ?? root).add(node_root_0);
  nodes["root"] = node_root_0;
  const mesh_root_0Geometry = endpoint_root_0
    ? new THREE.CylinderGeometry(endpoint_root_0.endRadius, endpoint_root_0.baseRadius, endpoint_root_0.length, 16, 6)
    : buildExtrudeGeometry({"points": [[0.5, 0.7068000000000001], [0.498807, 0.72056968], [0.495311, 0.7333999999999999], [0.489749, 0.74441848], [0.4825, 0.75287272], [0.474059, 0.75818664], [0.465, 0.76], [-0.465, 0.76], [-0.474059, 0.75818664], [-0.4825, 0.75287272], [-0.489749, 0.74441848], [-0.495311, 0.7333999999999999], [-0.498807, 0.72056968], [-0.5, 0.7068000000000001], [-0.5, -0.7068000000000001], [-0.498807, -0.72056968], [-0.495311, -0.7333999999999999], [-0.489749, -0.74441848], [-0.4825, -0.75287272], [-0.474059, -0.75818664], [-0.465, -0.76], [0.465, -0.76], [0.474059, -0.75818664], [0.4825, -0.75287272], [0.489749, -0.74441848], [0.495311, -0.7333999999999999], [0.498807, -0.72056968], [0.5, -0.7068000000000001]], "depth": 0.014});
  if (!endpoint_root_0) {
    mesh_root_0Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_root_0 = new THREE.Mesh(
    mesh_root_0Geometry,
    materialMap["board"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_root_0.name = "Rear cover board";
  if (endpoint_root_0) {
    mesh_root_0.position.copy(endpoint_root_0.midpoint);
    mesh_root_0.quaternion.copy(endpoint_root_0.quaternion);
  }
  mesh_root_0.castShadow = options.castShadow ?? true;
  mesh_root_0.receiveShadow = options.receiveShadow ?? true;
  mesh_root_0.userData.sculptComponent = {"id": "root", "name": "Rear cover board", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.5, 0.7068000000000001], [0.498807, 0.72056968], [0.495311, 0.7333999999999999], [0.489749, 0.74441848], [0.4825, 0.75287272], [0.474059, 0.75818664], [0.465, 0.76], [-0.465, 0.76], [-0.474059, 0.75818664], [-0.4825, 0.75287272], [-0.489749, 0.74441848], [-0.495311, 0.7333999999999999], [-0.498807, 0.72056968], [-0.5, 0.7068000000000001], [-0.5, -0.7068000000000001], [-0.498807, -0.72056968], [-0.495311, -0.7333999999999999], [-0.489749, -0.74441848], [-0.4825, -0.75287272], [-0.474059, -0.75818664], [-0.465, -0.76], [0.465, -0.76], [0.474059, -0.75818664], [0.4825, -0.75287272], [0.489749, -0.74441848], [0.495311, -0.7333999999999999], [0.498807, -0.72056968], [0.5, -0.7068000000000001]], "depth": 0.014}}, "parent": null, "attachment": null, "dimensions": {"width": 1, "height": 1.52, "depth": 0.014, "units": "relative", "confidence": 0.7}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "page-block-socket", "name": "page-block-socket", "position": [0.005, 0, 0.012], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "front-cover-socket", "name": "front-cover-socket", "position": [0, 0, 0.058], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "spine-socket", "name": "spine-socket", "position": [-0.486, 0, 0.002], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "board", "materialLayers": ["board"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 101, 112, 1)", "secondaryAlbedo": "rgba(143, 101, 112, 1)", "materialClass": "fabric", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_root_0.add(mesh_root_0);
  meshes["root"] = mesh_root_0;
  colliders["root"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_root_0);
  const socket_root_page_block_socket_0 = new THREE.Object3D();
  socket_root_page_block_socket_0.name = "page-block-socket";
  socket_root_page_block_socket_0.position.set(0.005, 0.0, 0.012);
  socket_root_page_block_socket_0.rotation.set(0.0, 0.0, 0.0);
  socket_root_page_block_socket_0.userData.socket = {"id": "page-block-socket", "name": "page-block-socket", "position": [0.005, 0, 0.012], "rotation": [0, 0, 0], "purpose": "layer contact"};
  node_root_0.add(socket_root_page_block_socket_0);
  sockets["root:page-block-socket"] = socket_root_page_block_socket_0;
  const socket_root_front_cover_socket_1 = new THREE.Object3D();
  socket_root_front_cover_socket_1.name = "front-cover-socket";
  socket_root_front_cover_socket_1.position.set(0.0, 0.0, 0.058);
  socket_root_front_cover_socket_1.rotation.set(0.0, 0.0, 0.0);
  socket_root_front_cover_socket_1.userData.socket = {"id": "front-cover-socket", "name": "front-cover-socket", "position": [0, 0, 0.058], "rotation": [0, 0, 0], "purpose": "layer contact"};
  node_root_0.add(socket_root_front_cover_socket_1);
  sockets["root:front-cover-socket"] = socket_root_front_cover_socket_1;
  const socket_root_spine_socket_2 = new THREE.Object3D();
  socket_root_spine_socket_2.name = "spine-socket";
  socket_root_spine_socket_2.position.set(-0.486, 0.0, 0.002);
  socket_root_spine_socket_2.rotation.set(0.0, 0.0, 0.0);
  socket_root_spine_socket_2.userData.socket = {"id": "spine-socket", "name": "spine-socket", "position": [-0.486, 0, 0.002], "rotation": [0, 0, 0], "purpose": "layer contact"};
  node_root_0.add(socket_root_spine_socket_2);
  sockets["root:spine-socket"] = socket_root_spine_socket_2;

  const endpoint_page_block_1 = makeAttachmentEndpoint(null);
  const node_page_block_1 = new THREE.Group();
  node_page_block_1.name = "Inset page block__pivot";
  node_page_block_1.scale.set(1, 1, 1);
  if (endpoint_page_block_1) {
    node_page_block_1.position.copy(endpoint_page_block_1.start);
    node_page_block_1.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_page_block_1.position.set(0.005, 0.0, 0.012);
    node_page_block_1.rotation.set(0.0, 0.0, 0.0);
  }
  node_page_block_1.userData.sculptComponent = {"id": "page-block", "name": "Inset page block", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.4825, 0.6882], [0.48134875499999996, 0.70160732], [0.477975115, 0.7141], [0.472607785, 0.72482852], [0.4656125, 0.73306028], [0.457466935, 0.73823436], [0.448725, 0.74], [-0.448725, 0.74], [-0.457466935, 0.73823436], [-0.4656125, 0.73306028], [-0.472607785, 0.72482852], [-0.477975115, 0.7141], [-0.48134875499999996, 0.70160732], [-0.4825, 0.6882], [-0.4825, -0.6882], [-0.48134875499999996, -0.70160732], [-0.477975115, -0.7141], [-0.472607785, -0.72482852], [-0.4656125, -0.73306028], [-0.457466935, -0.73823436], [-0.448725, -0.74], [0.448725, -0.74], [0.457466935, -0.73823436], [0.4656125, -0.73306028], [0.472607785, -0.72482852], [0.477975115, -0.7141], [0.48134875499999996, -0.70160732], [0.4825, -0.6882]], "depth": 0.048}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "page-block-socket", "localStart": [0.005, 0, 0.012], "localEnd": [0.005, 0, 0.06], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.965, "height": 1.48, "depth": 0.048, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.005, 0, 0.012], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "paper", "materialLayers": ["paper"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "page-block", "description": "page block", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}, {"id": "stacked-page-lines", "description": "stacked page lines", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(228, 214, 191, 1)", "secondaryAlbedo": "rgba(228, 214, 191, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_page_block_1.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["root"] ?? root).add(node_page_block_1);
  nodes["page-block"] = node_page_block_1;
  const mesh_page_block_1Geometry = endpoint_page_block_1
    ? new THREE.CylinderGeometry(endpoint_page_block_1.endRadius, endpoint_page_block_1.baseRadius, endpoint_page_block_1.length, 16, 6)
    : buildExtrudeGeometry({"points": [[0.4825, 0.6882], [0.48134875499999996, 0.70160732], [0.477975115, 0.7141], [0.472607785, 0.72482852], [0.4656125, 0.73306028], [0.457466935, 0.73823436], [0.448725, 0.74], [-0.448725, 0.74], [-0.457466935, 0.73823436], [-0.4656125, 0.73306028], [-0.472607785, 0.72482852], [-0.477975115, 0.7141], [-0.48134875499999996, 0.70160732], [-0.4825, 0.6882], [-0.4825, -0.6882], [-0.48134875499999996, -0.70160732], [-0.477975115, -0.7141], [-0.472607785, -0.72482852], [-0.4656125, -0.73306028], [-0.457466935, -0.73823436], [-0.448725, -0.74], [0.448725, -0.74], [0.457466935, -0.73823436], [0.4656125, -0.73306028], [0.472607785, -0.72482852], [0.477975115, -0.7141], [0.48134875499999996, -0.70160732], [0.4825, -0.6882]], "depth": 0.048});
  if (!endpoint_page_block_1) {
    mesh_page_block_1Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_page_block_1 = new THREE.Mesh(
    mesh_page_block_1Geometry,
    materialMap["paper"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_page_block_1.name = "Inset page block";
  if (endpoint_page_block_1) {
    mesh_page_block_1.position.copy(endpoint_page_block_1.midpoint);
    mesh_page_block_1.quaternion.copy(endpoint_page_block_1.quaternion);
  }
  mesh_page_block_1.castShadow = options.castShadow ?? true;
  mesh_page_block_1.receiveShadow = options.receiveShadow ?? true;
  mesh_page_block_1.userData.sculptComponent = {"id": "page-block", "name": "Inset page block", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.4825, 0.6882], [0.48134875499999996, 0.70160732], [0.477975115, 0.7141], [0.472607785, 0.72482852], [0.4656125, 0.73306028], [0.457466935, 0.73823436], [0.448725, 0.74], [-0.448725, 0.74], [-0.457466935, 0.73823436], [-0.4656125, 0.73306028], [-0.472607785, 0.72482852], [-0.477975115, 0.7141], [-0.48134875499999996, 0.70160732], [-0.4825, 0.6882], [-0.4825, -0.6882], [-0.48134875499999996, -0.70160732], [-0.477975115, -0.7141], [-0.472607785, -0.72482852], [-0.4656125, -0.73306028], [-0.457466935, -0.73823436], [-0.448725, -0.74], [0.448725, -0.74], [0.457466935, -0.73823436], [0.4656125, -0.73306028], [0.472607785, -0.72482852], [0.477975115, -0.7141], [0.48134875499999996, -0.70160732], [0.4825, -0.6882]], "depth": 0.048}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "page-block-socket", "localStart": [0.005, 0, 0.012], "localEnd": [0.005, 0, 0.06], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.965, "height": 1.48, "depth": 0.048, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.005, 0, 0.012], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "paper", "materialLayers": ["paper"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "page-block", "description": "page block", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}, {"id": "stacked-page-lines", "description": "stacked page lines", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(228, 214, 191, 1)", "secondaryAlbedo": "rgba(228, 214, 191, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_page_block_1.add(mesh_page_block_1);
  meshes["page-block"] = mesh_page_block_1;
  colliders["page-block"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_page_block_1);

  const endpoint_front_cover_2 = makeAttachmentEndpoint(null);
  const node_front_cover_2 = new THREE.Group();
  node_front_cover_2.name = "Front cover board__pivot";
  node_front_cover_2.scale.set(1, 1, 1);
  if (endpoint_front_cover_2) {
    node_front_cover_2.position.copy(endpoint_front_cover_2.start);
    node_front_cover_2.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_front_cover_2.position.set(0.0, 0.0, 0.058);
    node_front_cover_2.rotation.set(0.0, 0.0, 0.0);
  }
  node_front_cover_2.userData.sculptComponent = {"id": "front-cover", "name": "Front cover board", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.5, 0.7068000000000001], [0.498807, 0.72056968], [0.495311, 0.7333999999999999], [0.489749, 0.74441848], [0.4825, 0.75287272], [0.474059, 0.75818664], [0.465, 0.76], [-0.465, 0.76], [-0.474059, 0.75818664], [-0.4825, 0.75287272], [-0.489749, 0.74441848], [-0.495311, 0.7333999999999999], [-0.498807, 0.72056968], [-0.5, 0.7068000000000001], [-0.5, -0.7068000000000001], [-0.498807, -0.72056968], [-0.495311, -0.7333999999999999], [-0.489749, -0.74441848], [-0.4825, -0.75287272], [-0.474059, -0.75818664], [-0.465, -0.76], [0.465, -0.76], [0.474059, -0.75818664], [0.4825, -0.75287272], [0.489749, -0.74441848], [0.495311, -0.7333999999999999], [0.498807, -0.72056968], [0.5, -0.7068000000000001]], "depth": 0.014}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "front-cover-socket", "localStart": [0, 0, 0.058], "localEnd": [0, 0, 0.07200000000000001], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1, "height": 1.52, "depth": 0.014, "units": "relative", "confidence": 0.7}, "transform": {"position": [0, 0, 0.058], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "hinge", "pivot": {"mode": "explicit", "localPosition": [-0.49, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "photo-mount-socket", "name": "photo-mount-socket", "position": [0.015, 0.07, 0.013], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "title-paper-socket", "name": "title-paper-socket", "position": [0.02, -0.41, 0.013], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "clip-wire-socket", "name": "clip-wire-socket", "position": [0.32, 0.49, 0.02], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "board", "materialLayers": ["board"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rounded-corners", "description": "rounded corners", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 101, 112, 1)", "secondaryAlbedo": "rgba(143, 101, 112, 1)", "materialClass": "fabric", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_front_cover_2.userData.actionProfile = {"animationRole": "hinge", "pivot": {"mode": "explicit", "localPosition": [-0.49, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "photo-mount-socket", "name": "photo-mount-socket", "position": [0.015, 0.07, 0.013], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "title-paper-socket", "name": "title-paper-socket", "position": [0.02, -0.41, 0.013], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "clip-wire-socket", "name": "clip-wire-socket", "position": [0.32, 0.49, 0.02], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["root"] ?? root).add(node_front_cover_2);
  nodes["front-cover"] = node_front_cover_2;
  const mesh_front_cover_2Geometry = endpoint_front_cover_2
    ? new THREE.CylinderGeometry(endpoint_front_cover_2.endRadius, endpoint_front_cover_2.baseRadius, endpoint_front_cover_2.length, 16, 6)
    : buildExtrudeGeometry({"points": [[0.5, 0.7068000000000001], [0.498807, 0.72056968], [0.495311, 0.7333999999999999], [0.489749, 0.74441848], [0.4825, 0.75287272], [0.474059, 0.75818664], [0.465, 0.76], [-0.465, 0.76], [-0.474059, 0.75818664], [-0.4825, 0.75287272], [-0.489749, 0.74441848], [-0.495311, 0.7333999999999999], [-0.498807, 0.72056968], [-0.5, 0.7068000000000001], [-0.5, -0.7068000000000001], [-0.498807, -0.72056968], [-0.495311, -0.7333999999999999], [-0.489749, -0.74441848], [-0.4825, -0.75287272], [-0.474059, -0.75818664], [-0.465, -0.76], [0.465, -0.76], [0.474059, -0.75818664], [0.4825, -0.75287272], [0.489749, -0.74441848], [0.495311, -0.7333999999999999], [0.498807, -0.72056968], [0.5, -0.7068000000000001]], "depth": 0.014});
  if (!endpoint_front_cover_2) {
    mesh_front_cover_2Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_front_cover_2 = new THREE.Mesh(
    mesh_front_cover_2Geometry,
    materialMap["board"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_front_cover_2.name = "Front cover board";
  if (endpoint_front_cover_2) {
    mesh_front_cover_2.position.copy(endpoint_front_cover_2.midpoint);
    mesh_front_cover_2.quaternion.copy(endpoint_front_cover_2.quaternion);
  }
  mesh_front_cover_2.castShadow = options.castShadow ?? true;
  mesh_front_cover_2.receiveShadow = options.receiveShadow ?? true;
  mesh_front_cover_2.userData.sculptComponent = {"id": "front-cover", "name": "Front cover board", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.5, 0.7068000000000001], [0.498807, 0.72056968], [0.495311, 0.7333999999999999], [0.489749, 0.74441848], [0.4825, 0.75287272], [0.474059, 0.75818664], [0.465, 0.76], [-0.465, 0.76], [-0.474059, 0.75818664], [-0.4825, 0.75287272], [-0.489749, 0.74441848], [-0.495311, 0.7333999999999999], [-0.498807, 0.72056968], [-0.5, 0.7068000000000001], [-0.5, -0.7068000000000001], [-0.498807, -0.72056968], [-0.495311, -0.7333999999999999], [-0.489749, -0.74441848], [-0.4825, -0.75287272], [-0.474059, -0.75818664], [-0.465, -0.76], [0.465, -0.76], [0.474059, -0.75818664], [0.4825, -0.75287272], [0.489749, -0.74441848], [0.495311, -0.7333999999999999], [0.498807, -0.72056968], [0.5, -0.7068000000000001]], "depth": 0.014}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "front-cover-socket", "localStart": [0, 0, 0.058], "localEnd": [0, 0, 0.07200000000000001], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1, "height": 1.52, "depth": 0.014, "units": "relative", "confidence": 0.7}, "transform": {"position": [0, 0, 0.058], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "hinge", "pivot": {"mode": "explicit", "localPosition": [-0.49, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "photo-mount-socket", "name": "photo-mount-socket", "position": [0.015, 0.07, 0.013], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "title-paper-socket", "name": "title-paper-socket", "position": [0.02, -0.41, 0.013], "rotation": [0, 0, 0], "purpose": "layer contact"}, {"id": "clip-wire-socket", "name": "clip-wire-socket", "position": [0.32, 0.49, 0.02], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "board", "materialLayers": ["board"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rounded-corners", "description": "rounded corners", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 101, 112, 1)", "secondaryAlbedo": "rgba(143, 101, 112, 1)", "materialClass": "fabric", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_front_cover_2.add(mesh_front_cover_2);
  meshes["front-cover"] = mesh_front_cover_2;
  colliders["front-cover"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_front_cover_2);
  const socket_front_cover_photo_mount_socket_0 = new THREE.Object3D();
  socket_front_cover_photo_mount_socket_0.name = "photo-mount-socket";
  socket_front_cover_photo_mount_socket_0.position.set(0.015, 0.07, 0.013);
  socket_front_cover_photo_mount_socket_0.rotation.set(0.0, 0.0, 0.0);
  socket_front_cover_photo_mount_socket_0.userData.socket = {"id": "photo-mount-socket", "name": "photo-mount-socket", "position": [0.015, 0.07, 0.013], "rotation": [0, 0, 0], "purpose": "layer contact"};
  node_front_cover_2.add(socket_front_cover_photo_mount_socket_0);
  sockets["front-cover:photo-mount-socket"] = socket_front_cover_photo_mount_socket_0;
  const socket_front_cover_title_paper_socket_1 = new THREE.Object3D();
  socket_front_cover_title_paper_socket_1.name = "title-paper-socket";
  socket_front_cover_title_paper_socket_1.position.set(0.02, -0.41, 0.013);
  socket_front_cover_title_paper_socket_1.rotation.set(0.0, 0.0, 0.0);
  socket_front_cover_title_paper_socket_1.userData.socket = {"id": "title-paper-socket", "name": "title-paper-socket", "position": [0.02, -0.41, 0.013], "rotation": [0, 0, 0], "purpose": "layer contact"};
  node_front_cover_2.add(socket_front_cover_title_paper_socket_1);
  sockets["front-cover:title-paper-socket"] = socket_front_cover_title_paper_socket_1;
  const socket_front_cover_clip_wire_socket_2 = new THREE.Object3D();
  socket_front_cover_clip_wire_socket_2.name = "clip-wire-socket";
  socket_front_cover_clip_wire_socket_2.position.set(0.32, 0.49, 0.02);
  socket_front_cover_clip_wire_socket_2.rotation.set(0.0, 0.0, 0.0);
  socket_front_cover_clip_wire_socket_2.userData.socket = {"id": "clip-wire-socket", "name": "clip-wire-socket", "position": [0.32, 0.49, 0.02], "rotation": [0, 0, 0], "purpose": "layer contact"};
  node_front_cover_2.add(socket_front_cover_clip_wire_socket_2);
  sockets["front-cover:clip-wire-socket"] = socket_front_cover_clip_wire_socket_2;

  const endpoint_spine_3 = makeAttachmentEndpoint(null);
  const node_spine_3 = new THREE.Group();
  node_spine_3.name = "Cloth spine wrap__pivot";
  node_spine_3.scale.set(1, 1, 1);
  if (endpoint_spine_3) {
    node_spine_3.position.copy(endpoint_spine_3.start);
    node_spine_3.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_spine_3.position.set(-0.486, 0.0, 0.002);
    node_spine_3.rotation.set(0.0, 0.0, 0.0);
  }
  node_spine_3.userData.sculptComponent = {"id": "spine", "name": "Cloth spine wrap", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.0175, 0.7068000000000001], [0.017458245, 0.72056968], [0.017335885000000002, 0.7333999999999999], [0.017141215, 0.74441848], [0.0168875, 0.75287272], [0.016592065000000003, 0.75818664], [0.016275, 0.76], [-0.016275, 0.76], [-0.016592065000000003, 0.75818664], [-0.0168875, 0.75287272], [-0.017141215, 0.74441848], [-0.017335885000000002, 0.7333999999999999], [-0.017458245, 0.72056968], [-0.0175, 0.7068000000000001], [-0.0175, -0.7068000000000001], [-0.017458245, -0.72056968], [-0.017335885000000002, -0.7333999999999999], [-0.017141215, -0.74441848], [-0.0168875, -0.75287272], [-0.016592065000000003, -0.75818664], [-0.016275, -0.76], [0.016275, -0.76], [0.016592065000000003, -0.75818664], [0.0168875, -0.75287272], [0.017141215, -0.74441848], [0.017335885000000002, -0.7333999999999999], [0.017458245, -0.72056968], [0.0175, -0.7068000000000001]], "depth": 0.075}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "spine-socket", "localStart": [-0.486, 0, 0.002], "localEnd": [-0.486, 0, 0.077], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.035, "height": 1.52, "depth": 0.075, "units": "relative", "confidence": 0.7}, "transform": {"position": [-0.486, 0, 0.002], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "board", "materialLayers": ["board"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "spine-wrap", "description": "spine wrap", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 101, 112, 1)", "secondaryAlbedo": "rgba(143, 101, 112, 1)", "materialClass": "fabric", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_spine_3.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["root"] ?? root).add(node_spine_3);
  nodes["spine"] = node_spine_3;
  const mesh_spine_3Geometry = endpoint_spine_3
    ? new THREE.CylinderGeometry(endpoint_spine_3.endRadius, endpoint_spine_3.baseRadius, endpoint_spine_3.length, 16, 6)
    : buildExtrudeGeometry({"points": [[0.0175, 0.7068000000000001], [0.017458245, 0.72056968], [0.017335885000000002, 0.7333999999999999], [0.017141215, 0.74441848], [0.0168875, 0.75287272], [0.016592065000000003, 0.75818664], [0.016275, 0.76], [-0.016275, 0.76], [-0.016592065000000003, 0.75818664], [-0.0168875, 0.75287272], [-0.017141215, 0.74441848], [-0.017335885000000002, 0.7333999999999999], [-0.017458245, 0.72056968], [-0.0175, 0.7068000000000001], [-0.0175, -0.7068000000000001], [-0.017458245, -0.72056968], [-0.017335885000000002, -0.7333999999999999], [-0.017141215, -0.74441848], [-0.0168875, -0.75287272], [-0.016592065000000003, -0.75818664], [-0.016275, -0.76], [0.016275, -0.76], [0.016592065000000003, -0.75818664], [0.0168875, -0.75287272], [0.017141215, -0.74441848], [0.017335885000000002, -0.7333999999999999], [0.017458245, -0.72056968], [0.0175, -0.7068000000000001]], "depth": 0.075});
  if (!endpoint_spine_3) {
    mesh_spine_3Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_spine_3 = new THREE.Mesh(
    mesh_spine_3Geometry,
    materialMap["board"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_spine_3.name = "Cloth spine wrap";
  if (endpoint_spine_3) {
    mesh_spine_3.position.copy(endpoint_spine_3.midpoint);
    mesh_spine_3.quaternion.copy(endpoint_spine_3.quaternion);
  }
  mesh_spine_3.castShadow = options.castShadow ?? true;
  mesh_spine_3.receiveShadow = options.receiveShadow ?? true;
  mesh_spine_3.userData.sculptComponent = {"id": "spine", "name": "Cloth spine wrap", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.0175, 0.7068000000000001], [0.017458245, 0.72056968], [0.017335885000000002, 0.7333999999999999], [0.017141215, 0.74441848], [0.0168875, 0.75287272], [0.016592065000000003, 0.75818664], [0.016275, 0.76], [-0.016275, 0.76], [-0.016592065000000003, 0.75818664], [-0.0168875, 0.75287272], [-0.017141215, 0.74441848], [-0.017335885000000002, 0.7333999999999999], [-0.017458245, 0.72056968], [-0.0175, 0.7068000000000001], [-0.0175, -0.7068000000000001], [-0.017458245, -0.72056968], [-0.017335885000000002, -0.7333999999999999], [-0.017141215, -0.74441848], [-0.0168875, -0.75287272], [-0.016592065000000003, -0.75818664], [-0.016275, -0.76], [0.016275, -0.76], [0.016592065000000003, -0.75818664], [0.0168875, -0.75287272], [0.017141215, -0.74441848], [0.017335885000000002, -0.7333999999999999], [0.017458245, -0.72056968], [0.0175, -0.7068000000000001]], "depth": 0.075}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "spine-socket", "localStart": [-0.486, 0, 0.002], "localEnd": [-0.486, 0, 0.077], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.035, "height": 1.52, "depth": 0.075, "units": "relative", "confidence": 0.7}, "transform": {"position": [-0.486, 0, 0.002], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "board", "materialLayers": ["board"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "spine-wrap", "description": "spine wrap", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 101, 112, 1)", "secondaryAlbedo": "rgba(143, 101, 112, 1)", "materialClass": "fabric", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_spine_3.add(mesh_spine_3);
  meshes["spine"] = mesh_spine_3;
  colliders["spine"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_spine_3);

  const endpoint_photo_mount_4 = makeAttachmentEndpoint(null);
  const node_photo_mount_4 = new THREE.Group();
  node_photo_mount_4.name = "Raised photo mount__pivot";
  node_photo_mount_4.scale.set(1, 1, 1);
  if (endpoint_photo_mount_4) {
    node_photo_mount_4.position.copy(endpoint_photo_mount_4.start);
    node_photo_mount_4.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_photo_mount_4.position.set(0.015, 0.07, 0.013);
    node_photo_mount_4.rotation.set(0.0, 0.0, 0.0);
  }
  node_photo_mount_4.userData.sculptComponent = {"id": "photo-mount", "name": "Raised photo mount", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.385, 0.42315], [0.38408139, 0.43139369], [0.38138947, 0.439075], [0.37710673, 0.44567159], [0.371525, 0.45073301], [0.36502543000000004, 0.45391437], [0.35805000000000003, 0.455], [-0.35805000000000003, 0.455], [-0.36502543000000004, 0.45391437], [-0.371525, 0.45073301], [-0.37710673, 0.44567159], [-0.38138947, 0.439075], [-0.38408139, 0.43139369], [-0.385, 0.42315], [-0.385, -0.42315], [-0.38408139, -0.43139369], [-0.38138947, -0.439075], [-0.37710673, -0.44567159], [-0.371525, -0.45073301], [-0.36502543000000004, -0.45391437], [-0.35805000000000003, -0.455], [0.35805000000000003, -0.455], [0.36502543000000004, -0.45391437], [0.371525, -0.45073301], [0.37710673, -0.44567159], [0.38138947, -0.439075], [0.38408139, -0.43139369], [0.385, -0.42315]], "depth": 0.006}}, "parent": "front-cover", "attachment": {"parentId": "front-cover", "parentSocket": "photo-mount-socket", "localStart": [0.015, 0.07, 0.013], "localEnd": [0.015, 0.07, 0.019], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.77, "height": 0.91, "depth": 0.006, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.015, 0.07, 0.013], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "photo-print-socket", "name": "photo-print-socket", "position": [0, 0.055, 0.005], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "paper", "materialLayers": ["paper"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "photo-raised-lip", "description": "photo raised lip", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(228, 214, 191, 1)", "secondaryAlbedo": "rgba(228, 214, 191, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_photo_mount_4.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "photo-print-socket", "name": "photo-print-socket", "position": [0, 0.055, 0.005], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["front-cover"] ?? root).add(node_photo_mount_4);
  nodes["photo-mount"] = node_photo_mount_4;
  const mesh_photo_mount_4Geometry = endpoint_photo_mount_4
    ? new THREE.CylinderGeometry(endpoint_photo_mount_4.endRadius, endpoint_photo_mount_4.baseRadius, endpoint_photo_mount_4.length, 16, 6)
    : buildExtrudeGeometry({"points": [[0.385, 0.42315], [0.38408139, 0.43139369], [0.38138947, 0.439075], [0.37710673, 0.44567159], [0.371525, 0.45073301], [0.36502543000000004, 0.45391437], [0.35805000000000003, 0.455], [-0.35805000000000003, 0.455], [-0.36502543000000004, 0.45391437], [-0.371525, 0.45073301], [-0.37710673, 0.44567159], [-0.38138947, 0.439075], [-0.38408139, 0.43139369], [-0.385, 0.42315], [-0.385, -0.42315], [-0.38408139, -0.43139369], [-0.38138947, -0.439075], [-0.37710673, -0.44567159], [-0.371525, -0.45073301], [-0.36502543000000004, -0.45391437], [-0.35805000000000003, -0.455], [0.35805000000000003, -0.455], [0.36502543000000004, -0.45391437], [0.371525, -0.45073301], [0.37710673, -0.44567159], [0.38138947, -0.439075], [0.38408139, -0.43139369], [0.385, -0.42315]], "depth": 0.006});
  if (!endpoint_photo_mount_4) {
    mesh_photo_mount_4Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_photo_mount_4 = new THREE.Mesh(
    mesh_photo_mount_4Geometry,
    materialMap["paper"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_photo_mount_4.name = "Raised photo mount";
  if (endpoint_photo_mount_4) {
    mesh_photo_mount_4.position.copy(endpoint_photo_mount_4.midpoint);
    mesh_photo_mount_4.quaternion.copy(endpoint_photo_mount_4.quaternion);
  }
  mesh_photo_mount_4.castShadow = options.castShadow ?? true;
  mesh_photo_mount_4.receiveShadow = options.receiveShadow ?? true;
  mesh_photo_mount_4.userData.sculptComponent = {"id": "photo-mount", "name": "Raised photo mount", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.385, 0.42315], [0.38408139, 0.43139369], [0.38138947, 0.439075], [0.37710673, 0.44567159], [0.371525, 0.45073301], [0.36502543000000004, 0.45391437], [0.35805000000000003, 0.455], [-0.35805000000000003, 0.455], [-0.36502543000000004, 0.45391437], [-0.371525, 0.45073301], [-0.37710673, 0.44567159], [-0.38138947, 0.439075], [-0.38408139, 0.43139369], [-0.385, 0.42315], [-0.385, -0.42315], [-0.38408139, -0.43139369], [-0.38138947, -0.439075], [-0.37710673, -0.44567159], [-0.371525, -0.45073301], [-0.36502543000000004, -0.45391437], [-0.35805000000000003, -0.455], [0.35805000000000003, -0.455], [0.36502543000000004, -0.45391437], [0.371525, -0.45073301], [0.37710673, -0.44567159], [0.38138947, -0.439075], [0.38408139, -0.43139369], [0.385, -0.42315]], "depth": 0.006}}, "parent": "front-cover", "attachment": {"parentId": "front-cover", "parentSocket": "photo-mount-socket", "localStart": [0.015, 0.07, 0.013], "localEnd": [0.015, 0.07, 0.019], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.77, "height": 0.91, "depth": 0.006, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.015, 0.07, 0.013], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "photo-print-socket", "name": "photo-print-socket", "position": [0, 0.055, 0.005], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "paper", "materialLayers": ["paper"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "photo-raised-lip", "description": "photo raised lip", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(228, 214, 191, 1)", "secondaryAlbedo": "rgba(228, 214, 191, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_photo_mount_4.add(mesh_photo_mount_4);
  meshes["photo-mount"] = mesh_photo_mount_4;
  colliders["photo-mount"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_photo_mount_4);
  const socket_photo_mount_photo_print_socket_0 = new THREE.Object3D();
  socket_photo_mount_photo_print_socket_0.name = "photo-print-socket";
  socket_photo_mount_photo_print_socket_0.position.set(0.0, 0.055, 0.005);
  socket_photo_mount_photo_print_socket_0.rotation.set(0.0, 0.0, 0.0);
  socket_photo_mount_photo_print_socket_0.userData.socket = {"id": "photo-print-socket", "name": "photo-print-socket", "position": [0, 0.055, 0.005], "rotation": [0, 0, 0], "purpose": "layer contact"};
  node_photo_mount_4.add(socket_photo_mount_photo_print_socket_0);
  sockets["photo-mount:photo-print-socket"] = socket_photo_mount_photo_print_socket_0;

  const endpoint_photo_print_5 = makeAttachmentEndpoint(null);
  const node_photo_print_5 = new THREE.Group();
  node_photo_print_5.name = "Photo print carrier__pivot";
  node_photo_print_5.scale.set(1, 1, 1);
  if (endpoint_photo_print_5) {
    node_photo_print_5.position.copy(endpoint_photo_print_5.start);
    node_photo_print_5.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_photo_print_5.position.set(0.0, 0.055, 0.005);
    node_photo_print_5.rotation.set(0.0, 0.0, 0.0);
  }
  node_photo_print_5.userData.sculptComponent = {"id": "photo-print", "name": "Photo print carrier", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.34, 0.3348], [0.33918876000000003, 0.34132248], [0.33681148000000005, 0.3474], [0.33302932, 0.35261928], [0.3281, 0.35662392], [0.32236012, 0.35914103999999997], [0.31620000000000004, 0.36], [-0.31620000000000004, 0.36], [-0.32236012, 0.35914103999999997], [-0.3281, 0.35662392], [-0.33302932, 0.35261928], [-0.33681148000000005, 0.3474], [-0.33918876000000003, 0.34132248], [-0.34, 0.3348], [-0.34, -0.3348], [-0.33918876000000003, -0.34132248], [-0.33681148000000005, -0.3474], [-0.33302932, -0.35261928], [-0.3281, -0.35662392], [-0.32236012, -0.35914103999999997], [-0.31620000000000004, -0.36], [0.31620000000000004, -0.36], [0.32236012, -0.35914103999999997], [0.3281, -0.35662392], [0.33302932, -0.35261928], [0.33681148000000005, -0.3474], [0.33918876000000003, -0.34132248], [0.34, -0.3348]], "depth": 0.0015}}, "parent": "photo-mount", "attachment": {"parentId": "photo-mount", "parentSocket": "photo-print-socket", "localStart": [0, 0.055, 0.005], "localEnd": [0, 0.055, 0.006500000000000001], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.68, "height": 0.72, "depth": 0.0015, "units": "relative", "confidence": 0.7}, "transform": {"position": [0, 0.055, 0.005], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "eye-tape-socket", "name": "eye-tape-socket", "position": [0.005, 0.16, 0.001], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "print", "materialLayers": ["print"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(216, 200, 198, 1)", "secondaryAlbedo": "rgba(216, 200, 198, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_photo_print_5.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "eye-tape-socket", "name": "eye-tape-socket", "position": [0.005, 0.16, 0.001], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["photo-mount"] ?? root).add(node_photo_print_5);
  nodes["photo-print"] = node_photo_print_5;
  const mesh_photo_print_5Geometry = endpoint_photo_print_5
    ? new THREE.CylinderGeometry(endpoint_photo_print_5.endRadius, endpoint_photo_print_5.baseRadius, endpoint_photo_print_5.length, 16, 6)
    : buildExtrudeGeometry({"points": [[0.34, 0.3348], [0.33918876000000003, 0.34132248], [0.33681148000000005, 0.3474], [0.33302932, 0.35261928], [0.3281, 0.35662392], [0.32236012, 0.35914103999999997], [0.31620000000000004, 0.36], [-0.31620000000000004, 0.36], [-0.32236012, 0.35914103999999997], [-0.3281, 0.35662392], [-0.33302932, 0.35261928], [-0.33681148000000005, 0.3474], [-0.33918876000000003, 0.34132248], [-0.34, 0.3348], [-0.34, -0.3348], [-0.33918876000000003, -0.34132248], [-0.33681148000000005, -0.3474], [-0.33302932, -0.35261928], [-0.3281, -0.35662392], [-0.32236012, -0.35914103999999997], [-0.31620000000000004, -0.36], [0.31620000000000004, -0.36], [0.32236012, -0.35914103999999997], [0.3281, -0.35662392], [0.33302932, -0.35261928], [0.33681148000000005, -0.3474], [0.33918876000000003, -0.34132248], [0.34, -0.3348]], "depth": 0.0015});
  if (!endpoint_photo_print_5) {
    mesh_photo_print_5Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_photo_print_5 = new THREE.Mesh(
    mesh_photo_print_5Geometry,
    materialMap["print"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_photo_print_5.name = "Photo print carrier";
  if (endpoint_photo_print_5) {
    mesh_photo_print_5.position.copy(endpoint_photo_print_5.midpoint);
    mesh_photo_print_5.quaternion.copy(endpoint_photo_print_5.quaternion);
  }
  mesh_photo_print_5.castShadow = options.castShadow ?? true;
  mesh_photo_print_5.receiveShadow = options.receiveShadow ?? true;
  mesh_photo_print_5.userData.sculptComponent = {"id": "photo-print", "name": "Photo print carrier", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.34, 0.3348], [0.33918876000000003, 0.34132248], [0.33681148000000005, 0.3474], [0.33302932, 0.35261928], [0.3281, 0.35662392], [0.32236012, 0.35914103999999997], [0.31620000000000004, 0.36], [-0.31620000000000004, 0.36], [-0.32236012, 0.35914103999999997], [-0.3281, 0.35662392], [-0.33302932, 0.35261928], [-0.33681148000000005, 0.3474], [-0.33918876000000003, 0.34132248], [-0.34, 0.3348], [-0.34, -0.3348], [-0.33918876000000003, -0.34132248], [-0.33681148000000005, -0.3474], [-0.33302932, -0.35261928], [-0.3281, -0.35662392], [-0.32236012, -0.35914103999999997], [-0.31620000000000004, -0.36], [0.31620000000000004, -0.36], [0.32236012, -0.35914103999999997], [0.3281, -0.35662392], [0.33302932, -0.35261928], [0.33681148000000005, -0.3474], [0.33918876000000003, -0.34132248], [0.34, -0.3348]], "depth": 0.0015}}, "parent": "photo-mount", "attachment": {"parentId": "photo-mount", "parentSocket": "photo-print-socket", "localStart": [0, 0.055, 0.005], "localEnd": [0, 0.055, 0.006500000000000001], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.68, "height": 0.72, "depth": 0.0015, "units": "relative", "confidence": 0.7}, "transform": {"position": [0, 0.055, 0.005], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "eye-tape-socket", "name": "eye-tape-socket", "position": [0.005, 0.16, 0.001], "rotation": [0, 0, 0], "purpose": "layer contact"}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "print", "materialLayers": ["print"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(216, 200, 198, 1)", "secondaryAlbedo": "rgba(216, 200, 198, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_photo_print_5.add(mesh_photo_print_5);
  meshes["photo-print"] = mesh_photo_print_5;
  colliders["photo-print"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_photo_print_5);
  const socket_photo_print_eye_tape_socket_0 = new THREE.Object3D();
  socket_photo_print_eye_tape_socket_0.name = "eye-tape-socket";
  socket_photo_print_eye_tape_socket_0.position.set(0.005, 0.16, 0.001);
  socket_photo_print_eye_tape_socket_0.rotation.set(0.0, 0.0, 0.0);
  socket_photo_print_eye_tape_socket_0.userData.socket = {"id": "eye-tape-socket", "name": "eye-tape-socket", "position": [0.005, 0.16, 0.001], "rotation": [0, 0, 0], "purpose": "layer contact"};
  node_photo_print_5.add(socket_photo_print_eye_tape_socket_0);
  sockets["photo-print:eye-tape-socket"] = socket_photo_print_eye_tape_socket_0;

  const endpoint_title_paper_6 = makeAttachmentEndpoint(null);
  const node_title_paper_6 = new THREE.Group();
  node_title_paper_6.name = "Lower title paper__pivot";
  node_title_paper_6.scale.set(1, 1, 1);
  if (endpoint_title_paper_6) {
    node_title_paper_6.position.copy(endpoint_title_paper_6.start);
    node_title_paper_6.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_title_paper_6.position.set(0.02, -0.41, 0.013);
    node_title_paper_6.rotation.set(0.0, 0.0, 0.0);
  }
  node_title_paper_6.userData.sculptComponent = {"id": "title-paper", "name": "Lower title paper", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.36, 0.1116], [0.35914103999999997, 0.11377416], [0.35662392, 0.11579999999999999], [0.35261928, 0.11753976], [0.3474, 0.11887463999999999], [0.34132248, 0.11971367999999999], [0.3348, 0.12], [-0.3348, 0.12], [-0.34132248, 0.11971367999999999], [-0.3474, 0.11887463999999999], [-0.35261928, 0.11753976], [-0.35662392, 0.11579999999999999], [-0.35914103999999997, 0.11377416], [-0.36, 0.1116], [-0.36, -0.1116], [-0.35914103999999997, -0.11377416], [-0.35662392, -0.11579999999999999], [-0.35261928, -0.11753976], [-0.3474, -0.11887463999999999], [-0.34132248, -0.11971367999999999], [-0.3348, -0.12], [0.3348, -0.12], [0.34132248, -0.11971367999999999], [0.3474, -0.11887463999999999], [0.35261928, -0.11753976], [0.35662392, -0.11579999999999999], [0.35914103999999997, -0.11377416], [0.36, -0.1116]], "depth": 0.0015}}, "parent": "front-cover", "attachment": {"parentId": "front-cover", "parentSocket": "title-paper-socket", "localStart": [0.02, -0.41, 0.013], "localEnd": [0.02, -0.41, 0.014499999999999999], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.72, "height": 0.24, "depth": 0.0015, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.02, -0.41, 0.013], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "paper", "materialLayers": ["paper"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "title-paper-lip", "description": "title paper lip", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(228, 214, 191, 1)", "secondaryAlbedo": "rgba(228, 214, 191, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_title_paper_6.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["front-cover"] ?? root).add(node_title_paper_6);
  nodes["title-paper"] = node_title_paper_6;
  const mesh_title_paper_6Geometry = endpoint_title_paper_6
    ? new THREE.CylinderGeometry(endpoint_title_paper_6.endRadius, endpoint_title_paper_6.baseRadius, endpoint_title_paper_6.length, 16, 6)
    : buildExtrudeGeometry({"points": [[0.36, 0.1116], [0.35914103999999997, 0.11377416], [0.35662392, 0.11579999999999999], [0.35261928, 0.11753976], [0.3474, 0.11887463999999999], [0.34132248, 0.11971367999999999], [0.3348, 0.12], [-0.3348, 0.12], [-0.34132248, 0.11971367999999999], [-0.3474, 0.11887463999999999], [-0.35261928, 0.11753976], [-0.35662392, 0.11579999999999999], [-0.35914103999999997, 0.11377416], [-0.36, 0.1116], [-0.36, -0.1116], [-0.35914103999999997, -0.11377416], [-0.35662392, -0.11579999999999999], [-0.35261928, -0.11753976], [-0.3474, -0.11887463999999999], [-0.34132248, -0.11971367999999999], [-0.3348, -0.12], [0.3348, -0.12], [0.34132248, -0.11971367999999999], [0.3474, -0.11887463999999999], [0.35261928, -0.11753976], [0.35662392, -0.11579999999999999], [0.35914103999999997, -0.11377416], [0.36, -0.1116]], "depth": 0.0015});
  if (!endpoint_title_paper_6) {
    mesh_title_paper_6Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_title_paper_6 = new THREE.Mesh(
    mesh_title_paper_6Geometry,
    materialMap["paper"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_title_paper_6.name = "Lower title paper";
  if (endpoint_title_paper_6) {
    mesh_title_paper_6.position.copy(endpoint_title_paper_6.midpoint);
    mesh_title_paper_6.quaternion.copy(endpoint_title_paper_6.quaternion);
  }
  mesh_title_paper_6.castShadow = options.castShadow ?? true;
  mesh_title_paper_6.receiveShadow = options.receiveShadow ?? true;
  mesh_title_paper_6.userData.sculptComponent = {"id": "title-paper", "name": "Lower title paper", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.36, 0.1116], [0.35914103999999997, 0.11377416], [0.35662392, 0.11579999999999999], [0.35261928, 0.11753976], [0.3474, 0.11887463999999999], [0.34132248, 0.11971367999999999], [0.3348, 0.12], [-0.3348, 0.12], [-0.34132248, 0.11971367999999999], [-0.3474, 0.11887463999999999], [-0.35261928, 0.11753976], [-0.35662392, 0.11579999999999999], [-0.35914103999999997, 0.11377416], [-0.36, 0.1116], [-0.36, -0.1116], [-0.35914103999999997, -0.11377416], [-0.35662392, -0.11579999999999999], [-0.35261928, -0.11753976], [-0.3474, -0.11887463999999999], [-0.34132248, -0.11971367999999999], [-0.3348, -0.12], [0.3348, -0.12], [0.34132248, -0.11971367999999999], [0.3474, -0.11887463999999999], [0.35261928, -0.11753976], [0.35662392, -0.11579999999999999], [0.35914103999999997, -0.11377416], [0.36, -0.1116]], "depth": 0.0015}}, "parent": "front-cover", "attachment": {"parentId": "front-cover", "parentSocket": "title-paper-socket", "localStart": [0.02, -0.41, 0.013], "localEnd": [0.02, -0.41, 0.014499999999999999], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.72, "height": 0.24, "depth": 0.0015, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.02, -0.41, 0.013], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "paper", "materialLayers": ["paper"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "title-paper-lip", "description": "title paper lip", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(228, 214, 191, 1)", "secondaryAlbedo": "rgba(228, 214, 191, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_title_paper_6.add(mesh_title_paper_6);
  meshes["title-paper"] = mesh_title_paper_6;
  colliders["title-paper"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_title_paper_6);

  const endpoint_eye_tape_7 = makeAttachmentEndpoint(null);
  const node_eye_tape_7 = new THREE.Group();
  node_eye_tape_7.name = "Eye tape shallow strip__pivot";
  node_eye_tape_7.scale.set(1, 1, 1);
  if (endpoint_eye_tape_7) {
    node_eye_tape_7.position.copy(endpoint_eye_tape_7.start);
    node_eye_tape_7.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_eye_tape_7.position.set(0.005, 0.16, 0.001);
    node_eye_tape_7.rotation.set(0.0, 0.0, 0.0);
  }
  node_eye_tape_7.userData.sculptComponent = {"id": "eye-tape", "name": "Eye tape shallow strip", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.15, 0.020925], [0.1496421, 0.021332655], [0.14859329999999998, 0.0217125], [0.1469247, 0.022038705], [0.14475, 0.022288995], [0.1422177, 0.022446314999999998], [0.1395, 0.0225], [-0.1395, 0.0225], [-0.1422177, 0.022446314999999998], [-0.14475, 0.022288995], [-0.1469247, 0.022038705], [-0.14859329999999998, 0.0217125], [-0.1496421, 0.021332655], [-0.15, 0.020925], [-0.15, -0.020925], [-0.1496421, -0.021332655], [-0.14859329999999998, -0.0217125], [-0.1469247, -0.022038705], [-0.14475, -0.022288995], [-0.1422177, -0.022446314999999998], [-0.1395, -0.0225], [0.1395, -0.0225], [0.1422177, -0.022446314999999998], [0.14475, -0.022288995], [0.1469247, -0.022038705], [0.14859329999999998, -0.0217125], [0.1496421, -0.021332655], [0.15, -0.020925]], "depth": 0.0008}}, "parent": "photo-print", "attachment": {"parentId": "photo-print", "parentSocket": "eye-tape-socket", "localStart": [0.005, 0.16, 0.001], "localEnd": [0.005, 0.16, 0.0018], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.3, "height": 0.045, "depth": 0.0008, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.005, 0.16, 0.001], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "paper", "materialLayers": ["paper"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "eye-tape-lift", "description": "eye tape lift", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(228, 214, 191, 1)", "secondaryAlbedo": "rgba(228, 214, 191, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_eye_tape_7.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["photo-print"] ?? root).add(node_eye_tape_7);
  nodes["eye-tape"] = node_eye_tape_7;
  const mesh_eye_tape_7Geometry = endpoint_eye_tape_7
    ? new THREE.CylinderGeometry(endpoint_eye_tape_7.endRadius, endpoint_eye_tape_7.baseRadius, endpoint_eye_tape_7.length, 16, 6)
    : buildExtrudeGeometry({"points": [[0.15, 0.020925], [0.1496421, 0.021332655], [0.14859329999999998, 0.0217125], [0.1469247, 0.022038705], [0.14475, 0.022288995], [0.1422177, 0.022446314999999998], [0.1395, 0.0225], [-0.1395, 0.0225], [-0.1422177, 0.022446314999999998], [-0.14475, 0.022288995], [-0.1469247, 0.022038705], [-0.14859329999999998, 0.0217125], [-0.1496421, 0.021332655], [-0.15, 0.020925], [-0.15, -0.020925], [-0.1496421, -0.021332655], [-0.14859329999999998, -0.0217125], [-0.1469247, -0.022038705], [-0.14475, -0.022288995], [-0.1422177, -0.022446314999999998], [-0.1395, -0.0225], [0.1395, -0.0225], [0.1422177, -0.022446314999999998], [0.14475, -0.022288995], [0.1469247, -0.022038705], [0.14859329999999998, -0.0217125], [0.1496421, -0.021332655], [0.15, -0.020925]], "depth": 0.0008});
  if (!endpoint_eye_tape_7) {
    mesh_eye_tape_7Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_eye_tape_7 = new THREE.Mesh(
    mesh_eye_tape_7Geometry,
    materialMap["paper"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_eye_tape_7.name = "Eye tape shallow strip";
  if (endpoint_eye_tape_7) {
    mesh_eye_tape_7.position.copy(endpoint_eye_tape_7.midpoint);
    mesh_eye_tape_7.quaternion.copy(endpoint_eye_tape_7.quaternion);
  }
  mesh_eye_tape_7.castShadow = options.castShadow ?? true;
  mesh_eye_tape_7.receiveShadow = options.receiveShadow ?? true;
  mesh_eye_tape_7.userData.sculptComponent = {"id": "eye-tape", "name": "Eye tape shallow strip", "level": "meso", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Separate layered rigid paper/board element with a rounded rectangular perimeter, shallow volume and independent contact layer.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "profile2D": {"points": [[0.15, 0.020925], [0.1496421, 0.021332655], [0.14859329999999998, 0.0217125], [0.1469247, 0.022038705], [0.14475, 0.022288995], [0.1422177, 0.022446314999999998], [0.1395, 0.0225], [-0.1395, 0.0225], [-0.1422177, 0.022446314999999998], [-0.14475, 0.022288995], [-0.1469247, 0.022038705], [-0.14859329999999998, 0.0217125], [-0.1496421, 0.021332655], [-0.15, 0.020925], [-0.15, -0.020925], [-0.1496421, -0.021332655], [-0.14859329999999998, -0.0217125], [-0.1469247, -0.022038705], [-0.14475, -0.022288995], [-0.1422177, -0.022446314999999998], [-0.1395, -0.0225], [0.1395, -0.0225], [0.1422177, -0.022446314999999998], [0.14475, -0.022288995], [0.1469247, -0.022038705], [0.14859329999999998, -0.0217125], [0.1496421, -0.021332655], [0.15, -0.020925]], "depth": 0.0008}}, "parent": "photo-print", "attachment": {"parentId": "photo-print", "parentSocket": "eye-tape-socket", "localStart": [0.005, 0.16, 0.001], "localEnd": [0.005, 0.16, 0.0018], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.3, "height": 0.045, "depth": 0.0008, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.005, 0.16, 0.001], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "paper", "materialLayers": ["paper"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "eye-tape-lift", "description": "eye tape lift", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(228, 214, 191, 1)", "secondaryAlbedo": "rgba(228, 214, 191, 1)", "materialClass": "unknown", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_eye_tape_7.add(mesh_eye_tape_7);
  meshes["eye-tape"] = mesh_eye_tape_7;
  colliders["eye-tape"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_eye_tape_7);

  const attachment_clip_wire_8 = {"parentId": "front-cover", "parentSocket": "clip-wire-socket", "localStart": [0.32, 0.49, 0.02], "localEnd": [0.32, 0.49, 0.035], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]};
  const endpoint_clip_wire_8 = makeAttachmentEndpoint(attachment_clip_wire_8);
  const node_clip_wire_8 = new THREE.Group();
  node_clip_wire_8.name = "Raised paperclip wire__pivot";
  node_clip_wire_8.scale.set(1, 1, 1);
  if (endpoint_clip_wire_8) {
    node_clip_wire_8.position.copy(endpoint_clip_wire_8.start);
    node_clip_wire_8.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_clip_wire_8.position.set(0.32, 0.49, 0.02);
    node_clip_wire_8.rotation.set(0.0, 0.0, 0.0);
  }
  node_clip_wire_8.userData.sculptComponent = {"id": "clip-wire", "name": "Raised paperclip wire", "level": "micro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "fiber-strand", "topologyRationale": "Continuous thin bent wire follows a looped path, not a filled rectangular solid.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.023, -0.1, 0], [0.023, 0.09, 0], [0.018, 0.106, 0], [0.008, 0.11, 0], [-0.012, 0.11, 0], [-0.023, 0.098, 0], [-0.023, -0.095, 0], [-0.014, -0.11, 0], [0.002, -0.11, 0], [0.012, -0.1, 0], [0.012, 0.075, 0]], "radius": 0.003, "tubularSegments": 72, "radialSegments": 8, "closed": false, "capEnds": true}}, "parent": "front-cover", "attachment": {"parentId": "front-cover", "parentSocket": "clip-wire-socket", "localStart": [0.32, 0.49, 0.02], "localEnd": [0.32, 0.49, 0.035], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.05, "height": 0.22, "depth": 0.015, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.32, 0.49, 0.02], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "metal", "materialLayers": ["metal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "clip-wire", "description": "clip wire", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}, {"id": "clip-inner-turn", "description": "clip inner turn", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(163, 161, 156, 1)", "secondaryAlbedo": "rgba(163, 161, 156, 1)", "materialClass": "metal", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_clip_wire_8.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["front-cover"] ?? root).add(node_clip_wire_8);
  nodes["clip-wire"] = node_clip_wire_8;
  const mesh_clip_wire_8Geometry = endpoint_clip_wire_8
    ? new THREE.CylinderGeometry(endpoint_clip_wire_8.endRadius, endpoint_clip_wire_8.baseRadius, endpoint_clip_wire_8.length, 16, 6)
    : buildTubeGeometry({"points": [[0.023, -0.1, 0], [0.023, 0.09, 0], [0.018, 0.106, 0], [0.008, 0.11, 0], [-0.012, 0.11, 0], [-0.023, 0.098, 0], [-0.023, -0.095, 0], [-0.014, -0.11, 0], [0.002, -0.11, 0], [0.012, -0.1, 0], [0.012, 0.075, 0]], "radius": 0.003, "tubularSegments": 72, "radialSegments": 8, "closed": false, "capEnds": true});
  if (!endpoint_clip_wire_8) {
    mesh_clip_wire_8Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_clip_wire_8 = new THREE.Mesh(
    mesh_clip_wire_8Geometry,
    materialMap["metal"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_clip_wire_8.name = "Raised paperclip wire";
  if (endpoint_clip_wire_8) {
    mesh_clip_wire_8.position.copy(endpoint_clip_wire_8.midpoint);
    mesh_clip_wire_8.quaternion.copy(endpoint_clip_wire_8.quaternion);
  }
  mesh_clip_wire_8.castShadow = options.castShadow ?? true;
  mesh_clip_wire_8.receiveShadow = options.receiveShadow ?? true;
  mesh_clip_wire_8.userData.sculptComponent = {"id": "clip-wire", "name": "Raised paperclip wire", "level": "micro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "fiber-strand", "topologyRationale": "Continuous thin bent wire follows a looped path, not a filled rectangular solid.", "geometryDescriptor": {"topologyIntent": "rounded rectangle, shallow independently addressable volume", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "front planar UV from original cover artwork during material pass", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.023, -0.1, 0], [0.023, 0.09, 0], [0.018, 0.106, 0], [0.008, 0.11, 0], [-0.012, 0.11, 0], [-0.023, 0.098, 0], [-0.023, -0.095, 0], [-0.014, -0.11, 0], [0.002, -0.11, 0], [0.012, -0.1, 0], [0.012, 0.075, 0]], "radius": 0.003, "tubularSegments": 72, "radialSegments": 8, "closed": false, "capEnds": true}}, "parent": "front-cover", "attachment": {"parentId": "front-cover", "parentSocket": "clip-wire-socket", "localStart": [0.32, 0.49, 0.02], "localEnd": [0.32, 0.49, 0.035], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.003, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.05, "height": 0.22, "depth": 0.015, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.32, 0.49, 0.02], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "metal", "materialLayers": ["metal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "clip-wire", "description": "clip wire", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}, {"id": "clip-inner-turn", "description": "clip inner turn", "confidence": 0.8, "level": "micro", "evidence": ["full-object"]}], "surfaceDetail": {"macroRoughness": 0.05, "microRoughness": 0.02, "bumpAmplitude": 0.001, "normalPattern": "paper-fiber", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": "Reference is a structural guide; texture awaits material pass."}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(163, 161, 156, 1)", "secondaryAlbedo": "rgba(163, 161, 156, 1)", "materialClass": "metal", "materialClassConfidence": 0.8, "evidenceRefs": ["full-object"], "note": "Paper uses unknown because controlled taxonomy has no paper entry; paper fibers specified separately."}};
  node_clip_wire_8.add(mesh_clip_wire_8);
  meshes["clip-wire"] = mesh_clip_wire_8;
  colliders["clip-wire"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_clip_wire_8);

  root.userData.sculptRuntime = { nodes, meshes, sockets, colliders, destructionGroups } satisfies ProceduralModelRuntime;
  root.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  root.userData.actionReadiness = {
    note: 'Use root.userData.sculptRuntime.nodes for transforms, sockets for attachments, colliders for physics proxies, and destructionGroups for breakable sets.',
  };
  return root;
}

export function createLayeredClosedScrapbookLookDevLights(
  mode: 'neutral' | 'grazing' | 'reference' = 'neutral',
): THREE.Group {
  const lights = new THREE.Group();
  lights.name = "Layered closed scrapbook look-dev lights";
  const hemi = new THREE.HemisphereLight(
    mode === 'reference' ? 0xfff0d6 : 0xf2f4ff,
    0x363b42,
    mode === 'grazing' ? 0.28 : mode === 'reference' ? 0.72 : 0.85,
  );
  lights.add(hemi);
  const key = new THREE.DirectionalLight(
    mode === 'reference' ? 0xffcf8a : 0xfff4e8,
    mode === 'grazing' ? 4.2 : mode === 'reference' ? 2.6 : 2.15,
  );
  if (mode === 'grazing') key.position.set(7.5, 1.1, 4.0);
  else if (mode === 'reference') key.position.set(-4.5, 7.5, 5.0);
  else key.position.set(-4.0, 6.0, 5.5);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  key.shadow.bias = -0.00025;
  key.shadow.normalBias = 0.018;
  key.shadow.radius = 7;
  key.shadow.blurSamples = 24;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 30;
  key.shadow.camera.left = -2.6;
  key.shadow.camera.right = 2.6;
  key.shadow.camera.top = 2.6;
  key.shadow.camera.bottom = -2.6;
  key.shadow.camera.updateProjectionMatrix();
  lights.add(key);
  const fill = new THREE.DirectionalLight(0xa8c4ff, mode === 'grazing' ? 0.12 : 0.42);
  fill.position.set(4.0, 3.0, 3.5);
  lights.add(fill);
  const rim = new THREE.DirectionalLight(0xfff1c4, mode === 'grazing' ? 0.28 : 0.85);
  rim.position.set(0.5, 4.5, -6.0);
  lights.add(rim);
  lights.userData.reviewMode = mode;
  lights.userData.lightingFromPhoto = [{"type": "DirectionalLight", "role": "key", "position": [-3, 5, 7], "intensity": 2, "shadow": "soft contact shadow to lower right, no bloom", "note": "Art-directed approximation from IMG_4231/4232 diffuse miniature references, not measured photometry"}, {"type": "HemisphereLight", "role": "fill", "intensity": 1.2, "skyColor": "#fff4ed", "groundColor": "#746771", "toneMapping": "ACESFilmicToneMapping", "exposure": 1}, {"role": "environment", "description": "No HDR reflections. Neutral diffuse environment; ACES filmic exposure 1.0; no bloom. Low contrast matte paper, restrained wire highlight, soft contact shadow."}];
  lights.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  return lights;
}

// PBR materials (clearcoat/iridescence/transmission/anisotropy) need an environment
// map to visually behave as intended — call this once per renderer and assign the
// result to scene.environment before rendering. No external HDR asset required.
export function createLayeredClosedScrapbookEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  return texture;
}

// Plan 1.3 §3.2 — auto-framing by bounding box. The Divine Eye can only compare a
// render to the reference if the object is FRAMED consistently (an object framed
// differently scores as wrong even when its shape is right). This positions the camera
// deterministically from the object's bounding box so it fills the frame at a stable
// margin, and sets near/far to the object scale. Call after adding the model to the
// scene, and again on resize (after updating camera.aspect).
export function frameLayeredClosedScrapbookCamera(
  camera: THREE.PerspectiveCamera,
  object: THREE.Object3D,
  options: { margin?: number; azimuthDeg?: number; elevationDeg?: number } = {},
): void {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const margin = options.margin ?? 1.15;
  const maxDim = Math.max(size.x, size.y, size.z) * margin;
  const fov = (camera.fov * Math.PI) / 180;
  // distance so the largest object dimension fits vertically in the frame
  const distance = (maxDim / 2) / Math.tan(fov / 2);
  const az = ((options.azimuthDeg ?? 0) * Math.PI) / 180;
  const el = ((options.elevationDeg ?? 0) * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el),
  );
  camera.position.copy(center).addScaledVector(dir, distance);
  camera.near = Math.max(0.01, distance - maxDim);
  camera.far = distance + maxDim * 2;
  camera.lookAt(center);
  camera.updateProjectionMatrix();
}

// Plan 1.3 §3.2c — PRESENTATION composer (DOF + bloom). CRITICAL (R-POSTFX): this is
// for the showcase/hero render ONLY. The Divine Eye's EVALUATION render MUST use a
// plain renderer with NO composer — bloom blows highlights and DOF blurs edges, which
// would corrupt the deterministic IoU/DCD/edge/blowout signals. Enable dof/bloom ONLY
// when the reference photo actually exhibits them (detect_reference_effects.py authorizes).
export function createLayeredClosedScrapbookPresentationComposer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: { dof?: boolean; bloom?: boolean; bloomStrength?: number; dofFocus?: number; dofAperture?: number } = {},
): EffectComposer {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  if (options.dof) {
    composer.addPass(new BokehPass(scene, camera, {
      focus: options.dofFocus ?? 10.0,
      aperture: options.dofAperture ?? 0.0002,
      maxblur: 0.01,
    }));
  }
  if (options.bloom) {
    const size = new THREE.Vector2();
    renderer.getSize(size);
    composer.addPass(new UnrealBloomPass(size, options.bloomStrength ?? 0.4, 0.4, 0.85));
  }
  return composer;
}

export function configureLayeredClosedScrapbookRenderer(renderer: THREE.WebGLRenderer): void {
  // Load-bearing for view-dependent finishes (anodized / Doppler): without ACES + sRGB
  // the environment reflection reads flat/washed instead of a believable metal response.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}

export function createLayeredClosedScrapbookInspectControls(
  camera: THREE.Camera,
  domElement: HTMLElement,
): OrbitControls {
  // View-dependent finishes only read correctly once the user orbits — their color
  // comes from the environment reflection, not albedo, so free rotation matters here.
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.minDistance = 1.0;
  controls.maxDistance = 8.0;
  controls.autoRotate = false;
  return controls;
}
