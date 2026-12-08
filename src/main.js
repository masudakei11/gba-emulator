// main.js - browser UI wiring
import { GBA, KEY } from './gba.js';

const gba = new GBA();
const canvas = document.getElementById('screen');
const ctx = canvas.getContext('2d');
const imageData = ctx.createImageData(240, 160);
let running = false, lastFpsTime = performance.now(), fpsCount = 0, fps = 0;

const $ = (id) => document.getElementById(id);
function setStatus(s) { $('status').textContent = s; }

async function loadFile(file) {
  if (!file) return;
  const buf = new Uint8Array(await file.arrayBuffer());
  try {
    gba.loadROM(buf);
    setStatus(`ROM loaded: ${file.name} (${buf.length} bytes)`);
    draw();
  } catch (e) { setStatus('Error: ' + e.message); }
}
$('rom').addEventListener('change', (e) => loadFile(e.target.files[0]));
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); loadFile(e.dataTransfer.files[0]); });

function draw() {
  gba.render(imageData);
  ctx.putImageData(imageData, 0, 0);
  $('pc').textContent = '0x' + gba.cpu.r[15].toString(16).padStart(8, '0');
  $('fps').textContent = String(fps);
}
function loop() {
  if (!running) return;
  gba.runFrame();
  fpsCount++;
  const now = performance.now();
  if (now - lastFpsTime >= 1000) { fps = fpsCount; fpsCount = 0; lastFpsTime = now; }
  draw();
  requestAnimationFrame(loop);
}
$('start').addEventListener('click', () => { if (!running) { running = true; setStatus('Running'); requestAnimationFrame(loop); } });
$('pause').addEventListener('click', () => { running = false; setStatus('Paused'); });
$('reset').addEventListener('click', () => { gba.reset(); draw(); setStatus('Reset'); });

// Keyboard: Arrows, Z=B, X=A, A=L, S=R, Enter=Start, Shift=Select
const KEYMAP = {
  ArrowRight: KEY.RIGHT, ArrowLeft: KEY.LEFT, ArrowUp: KEY.UP, ArrowDown: KEY.DOWN,
  KeyZ: KEY.B, KeyX: KEY.A, KeyA: KEY.L, KeyS: KEY.R, Enter: KEY.START, ShiftLeft: KEY.SELECT, ShiftRight: KEY.SELECT,
};
addEventListener('keydown', (e) => { const k = KEYMAP[e.code]; if (k !== undefined) { gba.setKey(k, true); e.preventDefault(); } });
addEventListener('keyup', (e) => { const k = KEYMAP[e.code]; if (k !== undefined) { gba.setKey(k, false); e.preventDefault(); } });

draw();
setStatus('ROM を選択してください（.gba）');
