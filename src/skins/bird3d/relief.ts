import { BufferAttribute, BufferGeometry, CanvasTexture, Group, LinearFilter, LinearMipmapLinearFilter, Mesh, NoColorSpace, ShaderMaterial, Texture, Vector2, Vector4 } from 'three';

/** One part of the bird: where it lies in the picture, how thick it is, and how it hangs on the rest. */
export interface Part {
  box: [number, number, number, number];
  /** The thickness at its thickest, in points of the picture. */
  high: number;
  /** Where it is fastened. A part with this one bends from there: a wing. */
  pivot?: [number, number];
  /** How far in front of the middle it lies. */
  z?: number;
  /** How far the end of it leans back. */
  bend?: number;
  /** A wing beats, this much of the usual; with `sway` it only swings after the bird, as a hat does. */
  beat?: number;
  sway?: number;
  /** The part it hangs on: a lantern goes along with the wing that holds it. */
  on?: string;
  /** Not fastened at all: bubbles, petals. */
  float?: number;
  /** Partly clear, as sparks are. */
  raw?: boolean;
}
export interface Book {
  size: number;
  /** What there is to see of the picture: left, top, right, bottom. */
  seen: [number, number, number, number];
  parts: Record<string, Part>;
  /** Middle, half width, half height and slant of each eye, and what the lid is painted like. */
  eyes?: [number, number, number, number, number][];
  /** The tuft: it is still at the first height and free at the second. */
  crest?: [number, number];
}
/** Where a file of the bird lies. */
export type Source = (file: string) => string;
/** Where the mouse is, seen from the bird: -1 to 1. */
/** Where it looks, and what it does with itself: wings up (0-1), at rest (0-1), eyes shut (0-1), pressed flat (<1), turned round. */
export interface Mood { x: number; y: number; flap?: number; calm?: number; lid?: number; squash?: number; yaw?: number }

/** Points of the picture between two corners of the net. */
const STEP = 4;
/** How far away one looks from, in points of the picture. */
export const FAR = 2700;

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (a: number, b: number, v: number) => { const k = clamp((v - a) / (b - a)); return k * k * (3 - 2 * k); };

const VERTEX = /* glsl */ `
  uniform vec2 uPivot; uniform float uLong, uFlap, uSweep; uniform vec4 uCrest;
  varying vec2 vUv, vAt; varying vec3 vRest, vNow;
  attribute vec2 place;
  void main() {
    vec3 p = position, n = normal;
    if (uLong > 0.0) {
      // The root stays where it is; the further out, the more it goes along, and the later.
      vec2 d = p.xy - uPivot;
      float k = clamp(length(d) / uLong, 0.0, 1.2), a = uFlap * smoothstep(0.05, 1.0, k) , c = cos(a), s = sin(a);
      p.xy = uPivot + mat2(c, s, -s, c) * d;
      n.xy = mat2(c, s, -s, c) * n.xy;
      p.z += uSweep * k * k * uLong;
      n = normalize(n - vec3(normalize(d + 0.001) * uSweep * k * 2.0, 0.0) * n.z);
    }
    float free = smoothstep(uCrest.x, uCrest.y, p.y);
    p.x += uCrest.z * free; p.z += uCrest.w * free;
    vUv = uv; vAt = place; vRest = normal; vNow = normalize(normalMatrix * n);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D map, cut; uniform bool uBack; uniform vec3 uRim; uniform float uTurned, uLid, uFirm; uniform vec2 uGaze;
  uniform vec4 uEye[2]; uniform vec2 uSlant[2]; uniform vec4 uBox;
  varying vec2 vUv, vAt; varying vec3 vRest, vNow;
  vec2 uvOf(vec2 at) { return vec2((at.x - uBox.x) / uBox.z, 1.0 - (at.y - uBox.y) / uBox.w); }
  float gloss(vec3 n) { return pow(max(dot(n, normalize(vec3(-0.34, 0.56, 1.0))), 0.0), 26.0); }
  void main() {
    vec2 at = vAt; vec3 lid = vec3(0.0); float shut = 0.0, line = 0.0;
    if (!uBack) for (int i = 0; i < 2; i++) {
      if (uEye[i].z <= 0.0) continue;
      vec2 d = vAt - uEye[i].xy;
      d = vec2(d.x * uSlant[i].x + d.y * uSlant[i].y, d.y * uSlant[i].x - d.x * uSlant[i].y) / uEye[i].zw;
      float r = dot(d, d);
      if (r > 1.0) continue;
      // It looks where the mouse is: the black moves, the edge of the eye stays.
      at -= uGaze * (1.0 - r) * (1.0 - r) * uEye[i].z;
      float edge = -1.0 + 1.55 * uLid + 0.3 * d.x * d.x * uLid;
      shut = max(shut, smoothstep(edge + 0.05, edge - 0.05, d.y) * step(0.001, uLid) * smoothstep(1.0, 0.94, r));
      line = max(line, smoothstep(0.13, 0.05, abs(d.y - edge)) * step(0.001, uLid) * smoothstep(1.0, 0.8, r));
      lid = texture2D(map, uvOf(uEye[i].xy - vec2(-uSlant[i].y, uSlant[i].x) * uEye[i].w * 1.22)).rgb * (0.94 + 0.12 * d.y);
    }
    // Seen from the side the rim of the picture would be drawn out wide: there it takes the colour from further in.
    vec3 was = normalize(vRest);
    float side = uTurned * pow(1.0 - abs(was.z), 2.0);
    at += vec2(-was.x, was.y) * 24.0 * side;
    vec4 c = texture2D(map, uvOf(at), 4.0 * side);
    c.a = texture2D(cut, vUv).a;
    // Front and back meet where the picture grows clear; turned, that must not leave a gap between them.
    c.a = mix(c.a, smoothstep(0.0, 0.4, c.a), uFirm * uTurned);
    if (c.a < 0.02) discard;
    c.rgb = mix(mix(c.rgb, lid, shut), vec3(0.03, 0.13, 0.11), line);
    // The light of the picture is in it already. What is added is only the difference the turning makes.
    vec3 now = normalize(vNow), l = normalize(vec3(-0.42, 0.72, 0.62));
    if (uBack) was = vec3(-was.x, was.y, -was.z); // the back is as painted when one looks at the back
    float more = dot(now, l) - dot(was, l);
    c.rgb *= clamp(1.0 + 0.34 * more, 0.6, 1.22);
    c.rgb += 0.1 * max(0.0, gloss(now) - gloss(was));
    c.rgb += uRim * pow(1.0 - clamp(now.z, 0.0, 1.0), 4.0) * 0.34 * uTurned;
    gl_FragColor = vec4(c.rgb * c.a, c.a);
  }`;

async function picture(url: string): Promise<HTMLImageElement> {
  const i = new Image();
  i.decoding = 'async';
  i.src = url;
  await i.decode();
  return i;
}
function skinOf(image: HTMLImageElement): Texture {
  const t = new Texture(image);
  t.colorSpace = NoColorSpace; // it goes to the screen as it is
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
/** The thickness at every corner of the net. A picture knows only 256 steps, so they are smoothed out. */
function heights(image: HTMLImageElement, high: number): { w: number; h: number; z: Float32Array } {
  const c = document.createElement('canvas'), w = (c.width = image.naturalWidth), h = (c.height = image.naturalHeight), g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(image, 0, 0);
  const d = g.getImageData(0, 0, w, h).data;
  let z = new Float32Array(w * h);
  for (let i = 0; i < z.length; i++) z[i] = d[i * 4] < 3 ? 0 : (d[i * 4] / 255) * high;
  for (let n = 0; n < 3; n++) {
    const next = z.slice();
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (z[i] && z[i - 1] && z[i + 1] && z[i - w] && z[i + w]) next[i] = (z[i] * 4 + (z[i - 1] + z[i + 1] + z[i - w] + z[i + w]) * 2 + z[i - w - 1] + z[i - w + 1] + z[i + w - 1] + z[i + w + 1]) / 16;
    }
    z = next;
  }
  return { w, h, z };
}

/** Half of a part, the front or the back of it, as a net. */
function half(part: Part, size: number, net: ReturnType<typeof heights>, front: boolean): BufferGeometry {
  const { w, h, z } = net, [x0, y0, x1, y1] = part.box, middle = size / 2;
  const at = new Float32Array(w * h * 3), uv = new Float32Array(w * h * 2), place = new Float32Array(w * h * 2), faces: number[] = [];
  const long = part.bend ? longest(part) : 1;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = j * w + i, px = x0 + (i + 0.5) * STEP, py = y0 + (j + 0.5) * STEP;
    let deep = (front ? 1 : -0.86) * z[k] + (part.z ?? 0);
    if (part.pivot && part.bend) deep -= part.bend * (Math.hypot(px - part.pivot[0], py - part.pivot[1]) ** 2 / long) * 0.34;
    // What comes nearer would look larger: drawn in by that much, it is the picture again from the front.
    const same = (FAR - deep) / FAR;
    at.set([(px - middle) * same, (middle - py) * same, deep], k * 3);
    uv.set([(px - x0) / (x1 - x0), 1 - (py - y0) / (y1 - y0)], k * 2);
    place.set([px, py], k * 2);
  }
  const some = (i: number, j: number) => { for (let b = Math.max(0, j - 1); b <= Math.min(h - 1, j + 2); b++) for (let a = Math.max(0, i - 1); a <= Math.min(w - 1, i + 2); a++) if (z[b * w + a]) return true; return false; };
  for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
    if (!some(i, j)) continue;
    const a = j * w + i, b = a + 1, c = a + w, d = c + 1;
    if (front) faces.push(a, c, b, b, c, d); else faces.push(a, b, c, b, d, c);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(at, 3));
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  g.setAttribute('place', new BufferAttribute(place, 2));
  g.setIndex(faces);
  g.computeVertexNormals();
  return g;
}
const longest = ({ box: [x0, y0, x1, y1], pivot }: Part) => Math.max(...[[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => Math.hypot(x - pivot![0], y - pivot![1])));

interface Limb { name: string; part: Part; skins: ShaderMaterial[]; meshes: Mesh[]; side: number }

/**
 * The bird of a theme, with a body. Its skin is the picture itself, so that from the front it is that
 * picture; what is behind it is a real shape, that turns, beats its wings and goes round.
 */
export class Relief {
  readonly root = new Group();
  private readonly turning = new Group();
  private readonly limbs: Limb[] = [];
  private readonly look = { x: 0, y: 0 };
  private jump = -1;
  private happy = 0;
  private blink = 2;

  static async make(name: string, book: Book, source: Source, rim: [number, number, number]): Promise<Relief> {
    const bird = new Relief(book);
    await Promise.all(Object.entries(book.parts).map(async ([part, how]) => {
      const [front, back, depth] = await Promise.all(['', '.back', '.z'].map((k) => picture(source(`${name}.${part}${k}`))));
      bird.add(part, how, skinOf(front), skinOf(back), heights(depth, how.high), rim);
    }));
    return bird;
  }

  private constructor(private readonly book: Book) {
    const { box } = book.parts.body, m = book.size / 2, x = (box[0] + box[2]) / 2 - m, y = m - (box[1] + box[3]) / 2;
    // It turns about the middle of its body, not of the picture.
    this.turning.position.set(x, y, 0);
    const inner = new Group();
    inner.position.set(-x, -y, 0);
    inner.name = 'inner';
    this.turning.add(inner);
    this.root.add(this.turning);
  }

  private add(name: string, part: Part, front: Texture, back: Texture, net: ReturnType<typeof heights>, rim: [number, number, number]): void {
    const [x0, y0, x1, y1] = part.box, m = this.book.size / 2, trunk = name === 'body', eyes = (trunk && this.book.eyes) || [], crest = trunk ? this.book.crest : undefined;
    const shared = {
      uPivot: { value: part.pivot ? new Vector2(part.pivot[0] - m, m - part.pivot[1]) : new Vector2() },
      uLong: { value: part.pivot ? longest(part) : 0 }, uFlap: { value: 0 }, uSweep: { value: 0 },
      uCrest: { value: crest ? new Vector4(m - crest[0], m - crest[1], 0, 0) : new Vector4(1e6, 2e6, 0, 0) },
      cut: { value: front }, uRim: { value: rim }, uTurned: { value: 0 }, uLid: { value: 0 }, uFirm: { value: part.raw ? 0 : 1 }, uGaze: { value: new Vector2() },
      uEye: { value: [0, 1].map((i) => new Vector4(...(eyes[i]?.slice(0, 4) ?? [0, 0, 0, 0]))) },
      uSlant: { value: [0, 1].map((i) => new Vector2(Math.cos(eyes[i]?.[4] ?? 0), Math.sin(eyes[i]?.[4] ?? 0))) },
      uBox: { value: new Vector4(x0, y0, x1 - x0, y1 - y0) },
    };
    const skins = [false, true].map((isFront) => new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { ...shared, map: { value: isFront ? front : back }, uBack: { value: !isFront } }, transparent: true, premultipliedAlpha: true }));
    const meshes = skins.map((s, i) => new Mesh(half(part, this.book.size, net, i === 1), s));
    const limb: Limb = { name, part, skins, meshes, side: name === 'left' ? -1 : name === 'right' ? 1 : 0 };
    this.limbs.push(limb);
    this.turning.children[0].add(...meshes);
  }

  /** How high a jump has taken it, in points of the picture. The canvas goes up by it: inside, the wings and the hat were cut off. */
  rise = 0;

  /** Once around, for the joy of it. */
  tumble(): void { if (this.jump < 0) this.jump = 0; }

  update(t: number, dt: number, mood: Mood, turned = 0): void {
    const ease = 1 - Math.exp(-dt * 5);
    // Without a mouse nearby it looks about by itself.
    const still = Math.hypot(mood.x, mood.y) < 0.01;
    this.look.x = lerp(this.look.x, still ? Math.sin(t * 0.43) * 0.42 + Math.sin(t * 0.97 + 1) * 0.2 : mood.x, ease);
    this.look.y = lerp(this.look.y, still ? Math.sin(t * 0.61 + 2) * 0.22 : mood.y, ease);

    let round = 0, lift = 0, squash = 1, spread = 0;
    if (this.jump >= 0) {
      this.jump += dt / 1.15;
      const k = clamp(this.jump);
      // Down first, then up and round, and it gives when it is back.
      const down = smooth(0, 0.16, k) * smooth(0.3, 0.16, k), up = smooth(0.18, 0.5, k) * smooth(0.86, 0.5, k), land = smooth(0.8, 0.88, k) * smooth(1, 0.88, k);
      round = smooth(0.18, 0.84, k) * Math.PI * 2;
      lift = up * 130 - down * 34;
      squash = 1 - down * 0.14 - land * 0.1 + up * 0.05;
      spread = up;
      this.happy = 1.1;
      if (this.jump >= 1) this.jump = -1;
    }
    this.happy = Math.max(0, this.happy - dt);
    spread = Math.max(spread, mood.flap ?? 0);
    squash *= mood.squash ?? 1;
    turned += mood.yaw ?? 0;

    const breath = Math.sin(t * 2.2) * 0.011, wide = 1 / Math.sqrt(squash);
    this.root.position.y = Math.sin(t * 1.25) * 15;
    this.rise = lift;
    this.root.rotation.z = Math.sin(t * 0.8) * 0.035;
    this.turning.scale.set((1 - breath * 0.6) * wide, (1 + breath) * squash, (1 - breath * 0.6) * wide);
    const yaw = this.look.x * 0.46 + round + turned, pitch = -this.look.y * 0.32;
    this.turning.rotation.set(-pitch, yaw, -this.look.x * 0.05, 'YXZ');

    // Three beats and a glide; the tips come after the shoulders.
    const beat = 0.4 + 0.6 * smooth(-0.3, 0.5, Math.sin(t * 0.9)) * (1 - 0.8 * (mood.calm ?? 0)) + spread * 0.8, w = t * (6.4 + spread * 6);
    this.blink -= dt;
    if (this.blink < -0.17) this.blink = 1.8 + ((t * 7.3) % 1) * 3.4;
    const closing = this.blink > 0 ? 0 : 1 - Math.abs(this.blink + 0.085) / 0.085, lid = Math.max(closing, smooth(0, 0.2, this.happy), mood.lid ?? 0);
    const away = 1 - Math.cos(yaw), facing = Math.cos(yaw) >= 0;
    for (const { name, part, skins, meshes, side } of this.limbs) {
      const u = skins[0].uniforms;
      u.uTurned.value = clamp(away * 1.6 + Math.abs(pitch));
      if (part.sway) {
        // It comes after the bird, and hangs on whatever holds it.
        u.uFlap.value = part.sway * (Math.sin(t * 1.25 - 0.9) + Math.sin(t * 2.1) * 0.35 - this.look.x * 0.5) + spread * part.sway;
        const held = part.on && this.limbs.find((l) => l.name === part.on);
        if (held) { const [x, y, z] = this.moved(held, part.pivot!); meshes.forEach((m) => m.position.set(x, y, z)); }
      } else if (part.float) {
        meshes.forEach((m) => m.position.set(-this.look.x * 26, Math.sin(t * 0.9) * 13 - this.look.y * 14 + spread * 50, 0));
      } else if (side) {
        const own = beat * (part.beat ?? 1);
        u.uFlap.value = side * (Math.sin(w) * 0.2 * own + spread * 0.12);
        u.uSweep.value = Math.cos(w) * 0.2 * own;
      } else if (name === 'body') {
        u.uLid.value = lid;
        u.uGaze.value.set(clamp(this.look.x, -1, 1) * 0.2, clamp(this.look.y, -1, 1) * 0.16);
        u.uCrest.value.z = -Math.sin(t * 1.25 - 0.7) * 9 - this.look.x * 10;
        u.uCrest.value.w = Math.sin(t * 1.7) * 12 - spread * 40;
      }
      // Soft edges have to be drawn from the back to the front, and that changes when it goes round.
      // A hat goes all the way round the head: it always comes after it.
      const near = name === 'hat' ? 9 : (part.z ?? 0) * Math.cos(yaw) - (side || (part.on ? 1 : 0)) * Math.sin(yaw) * 200, order = Math.round(near) * 2;
      meshes[0].renderOrder = order + (facing ? 0 : 1);
      meshes[1].renderOrder = order + (facing ? 1 : 0);
    }
  }

  /** How far a point of a wing has gone from its place in the picture; as in the drawing of it above. */
  private moved({ part, skins }: Limb, at: [number, number]): [number, number, number] {
    const u = skins[0].uniforms, long = longest(part), x = at[0] - part.pivot![0], y = part.pivot![1] - at[1];
    const k = Math.min(1.2, Math.hypot(x, y) / long), a = u.uFlap.value * smooth(0.05, 1, k), c = Math.cos(a), s = Math.sin(a);
    return [c * x - s * y - x, s * x + c * y - y, u.uSweep.value * k * k * long];
  }

  dispose(): void {
    for (const { skins, meshes } of this.limbs) {
      meshes.forEach((m) => m.geometry.dispose());
      skins.forEach((s) => { (s.uniforms.map.value as CanvasTexture).dispose(); s.dispose(); });
    }
  }
}
