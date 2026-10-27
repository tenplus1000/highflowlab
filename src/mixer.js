// A colour mixer: a hue strip and a saturation/brightness square, so any colour can be made,
// not only the palette's. Drawn on canvases; no browser colour dialog.

export function hexToHsv(hex) {
  const [r, g, b] = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

export function hsvToHex({ h, s, v }) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0');
  };
  return `#${f(5)}${f(3)}${f(1)}`;
}

// The mixer element. `start` is the colour it opens on; `onPick(hex)` runs on "用這個顏色".
export function makeMixer(start, onPick) {
  const hsv = hexToHsv(/^#[0-9a-f]{6}$/i.test(start) ? start : '#ff8f8f');
  const box = document.createElement('div');
  box.className = 'mixer';
  const square = document.createElement('canvas');
  square.className = 'mx-square';
  square.width = 240;
  square.height = 120;
  const strip = document.createElement('canvas');
  strip.className = 'mx-strip';
  strip.width = 240;
  strip.height = 14;
  const row = document.createElement('div');
  row.className = 'mx-row';
  const swatch = document.createElement('span');
  swatch.className = 'mx-swatch';
  const code = document.createElement('input');
  code.className = 'mx-code';
  code.maxLength = 7;
  code.spellcheck = false;
  code.setAttribute('aria-label', '色碼');
  const use = document.createElement('button');
  use.type = 'button';
  use.className = 'btn small primary';
  use.textContent = '用這個顏色';
  row.append(swatch, code, use);
  box.append(square, strip, row);

  const draw = () => {
    const c = square.getContext('2d');
    c.fillStyle = hsvToHex({ h: hsv.h, s: 1, v: 1 });
    c.fillRect(0, 0, square.width, square.height);
    const white = c.createLinearGradient(0, 0, square.width, 0);
    white.addColorStop(0, '#fff');
    white.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = white;
    c.fillRect(0, 0, square.width, square.height);
    const black = c.createLinearGradient(0, 0, 0, square.height);
    black.addColorStop(0, 'rgba(0,0,0,0)');
    black.addColorStop(1, '#000');
    c.fillStyle = black;
    c.fillRect(0, 0, square.width, square.height);
    const x = hsv.s * square.width;
    const y = (1 - hsv.v) * square.height;
    c.strokeStyle = hsv.v > 0.5 ? '#000' : '#fff';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(x, y, 6, 0, Math.PI * 2);
    c.stroke();
    const t = strip.getContext('2d');
    const hues = t.createLinearGradient(0, 0, strip.width, 0);
    for (let k = 0; k <= 6; k++) hues.addColorStop(k / 6, hsvToHex({ h: k * 60, s: 1, v: 1 }));
    t.fillStyle = hues;
    t.fillRect(0, 0, strip.width, strip.height);
    t.fillStyle = '#fff';
    t.fillRect((hsv.h / 360) * strip.width - 1.5, 0, 3, strip.height);
    const hex = hsvToHex(hsv);
    swatch.style.background = hex;
    if (document.activeElement !== code) code.value = hex;
  };
  const drag = (el, set) => el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const at = (ev) => {
      const r = el.getBoundingClientRect();
      set(Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1), Math.min(Math.max((ev.clientY - r.top) / r.height, 0), 1));
      draw();
    };
    at(e);
    const up = () => { window.removeEventListener('pointermove', at); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', at);
    window.addEventListener('pointerup', up);
  });
  drag(square, (x, y) => { hsv.s = x; hsv.v = 1 - y; });
  drag(strip, (x) => { hsv.h = x * 360; });
  code.addEventListener('input', () => {
    if (/^#[0-9a-f]{6}$/i.test(code.value)) { Object.assign(hsv, hexToHsv(code.value)); draw(); }
  });
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') use.click(); });
  use.addEventListener('click', () => onPick(hsvToHex(hsv)));
  draw();
  return box;
}
