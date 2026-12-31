import { Color, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import type { Skin } from '../skins';
import { FAR, Relief, type Book, type Mood, type Source } from './relief';

/** The light that catches its edge when it turns, in the colour of the theme. */
const RIM: Record<Skin, string> = { emerald: '#7FF5CF', ocean: '#5EC2FF', sunset: '#FF9A62', rose: '#FFA6CB', gold: '#FFD27A', christmas: '#BFE3FF', newyear: '#B49CFF', ramadan: '#FFD48A' };
/** How much of the picture is seen, with room for the wings to go up. */
export const ROOM = 1.34;

/**
 * One stage for every bird on the page: a browser gives only a few of these contexts, and one is enough.
 * Each bird is drawn on it in turn, and copied onto the canvas it lives on.
 */
class Stage {
  private readonly renderer: WebGLRenderer;
  private readonly camera = new PerspectiveCamera(20, 1, 200, 6000);
  private readonly birds = new Map<string, { bird: Relief; scene: Scene; high: number }>();
  private size = 0;
  private lost = false;

  constructor() {
    this.renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true });
    this.renderer.setClearColor(0x000000, 0);
    this.camera.position.set(0, 0, FAR);
    // The graphics card can be taken away at any time (sleep, a new driver): then the pictures come back.
    this.renderer.domElement.addEventListener('webglcontextlost', () => { this.lost = true; });
  }

  /** Brings the bird called `key` in. Until then there is nothing to draw. */
  async enter(key: string, skin: Skin, book: Book, source: Source): Promise<void> {
    if (this.birds.has(key)) return;
    const c = new Color(RIM[skin]).convertLinearToSRGB(), bird = await Relief.make(skin, book, source, [c.r, c.g, c.b]), scene = new Scene();
    scene.add(bird.root);
    this.camera.fov = (Math.atan((book.size * ROOM) / 2 / FAR) * 360) / Math.PI;
    this.camera.updateProjectionMatrix();
    this.birds.set(key, { bird, scene, high: book.size * ROOM });
  }

  /** Draws the bird called `key` and copies it onto `to`, which is `size` points wide and as high. */
  draw(key: string, to: CanvasRenderingContext2D, size: number, t: number, dt: number, mood: Mood, turned = 0): boolean {
    const here = this.birds.get(key);
    if (!here || this.lost) return false;
    here.bird.update(t, dt, mood, turned);
    if (size > this.size) {
      this.size = size;
      this.renderer.setSize(size, size, false);
    }
    this.renderer.setViewport(0, 0, size, size);
    this.renderer.setScissor(0, 0, size, size);
    this.renderer.setScissorTest(true);
    this.renderer.render(here.scene, this.camera);
    to.clearRect(0, 0, to.canvas.width, to.canvas.height);
    // What was drawn stands in the lower left corner.
    to.drawImage(this.renderer.domElement, 0, this.size - size, size, size, 0, 0, to.canvas.width, to.canvas.height);
    return true;
  }

  /** What to put on the canvas while it jumps. */
  lift(key: string): string { const b = this.birds.get(key); return b?.bird.rise ? `translateY(${((-b.bird.rise / b.high) * 100).toFixed(2)}%)` : ''; }
  tumble(key: string): void { this.birds.get(key)?.bird.tumble(); }
  leave(key: string): void { this.birds.get(key)?.bird.dispose(); this.birds.delete(key); }
}

let stage: Stage | null | undefined;
/** Where the drawing lies on the picture of the bird: it is larger, for the wings. */
export function placeOf(book: Book): { left: string; top: string; width: string } {
  const [x0, y0, x1, y1] = book.seen, start = (book.size * (1 - ROOM)) / 2, share = (v: number, of: number) => `${((v / of) * 100).toFixed(2)}%`;
  return { left: share(start - x0, x1 - x0), top: share(start - y0, y1 - y0), width: share(book.size * ROOM, x1 - x0) };
}

/** null where this computer cannot do it well: the picture of the bird stays. */
export function theStage(): Stage | null {
  if (stage === undefined) {
    try { stage = new Stage(); } catch { stage = null; }
  }
  return stage;
}
export type { Mood, Stage };
