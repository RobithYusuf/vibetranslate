import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { drawFall, FALLS_MS } from '@/looks/tumble';
import type { Thrown } from '@/services/fall';

// The window that is there for one second: who rode on the wave of the recording popup falls through it
// (src-tauri/src/fall.rs). It lies over the popup and reaches further down, and it is as clear as glass.
const canvas = document.getElementById('c') as HTMLCanvasElement;
document.documentElement.style.cssText = document.body.style.cssText = 'margin:0;background:transparent;overflow:hidden';
canvas.style.cssText = 'display:block;width:100vw;height:100vh';

void listen<Thrown>('fall-go', async ({ payload: { picture, cut, left, top, zoom } }) => {
  const image = new Image(), g = canvas.getContext('2d');
  image.src = picture;
  await image.decode().catch(() => {});
  if (!g || !image.width) return void invoke('fall_over');
  const dpr = window.devicePixelRatio || 1, [w, h] = [window.innerWidth, window.innerHeight];
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  let start = 0;
  requestAnimationFrame(function draw(now) {
    // It is on the popup until here, and from here on it is drawn in this window.
    if (!start) { start = now; void emitTo('recording', 'fall-on'); }
    const t = now - start;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.setTransform(dpr * zoom, 0, 0, dpr * zoom, left * dpr, top * dpr);
    drawFall(g, image, cut, t, (h - top) / zoom);
    if (t < FALLS_MS + 250) requestAnimationFrame(draw);
    else void invoke('fall_over');
  });
}).then(() => emitTo('recording', 'fall-ready'));
