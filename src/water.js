// The grid as a water surface: a tap starts a ripple at the syllable you touched,
// rings spread out on a canvas over the page, and the cells they pass bob up and down.

const SPEED = 300;       // px per second
const LIFE = 1.7;        // seconds
const WIDTH = 34;        // width of the wave packet (px)
const BOB = 5;           // max cell lift (px)

export class Water {
  constructor(canvas, root) {
    this.canvas = canvas;
    this.root = root;
    this.ctx = canvas.getContext('2d');
    this.ripples = [];
    this.cells = [];
    this.raf = 0;
    this.ringColor = '255,255,255';
    this.resize();
    window.addEventListener('resize', () => { this.resize(); this.measure(); });
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.dpr = dpr;
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
  }

  // Cache cell centres in page coordinates (call after the grid re-renders).
  measure() {
    const sx = window.scrollX;
    const sy = window.scrollY;
    this.cells = Array.from(this.root.querySelectorAll('.cell')).map((el) => {
      const r = el.getBoundingClientRect();
      return { el, x: r.left + r.width / 2 + sx, y: r.top + r.height / 2 + sy, lifted: false };
    });
  }

  // Ripple from a point given in viewport coordinates.
  drop(clientX, clientY, strength = 1) {
    this.ripples.push({
      x: clientX + window.scrollX,
      y: clientY + window.scrollY,
      born: performance.now() / 1000,
      strength,
    });
    if (this.ripples.length > 24) this.ripples.shift();
    if (!this.raf) this.raf = requestAnimationFrame(() => this.frame());
  }

  frame() {
    const now = performance.now() / 1000;
    this.ripples = this.ripples.filter((r) => now - r.born < LIFE);
    this.draw(now);
    this.bob(now);
    if (this.ripples.length) this.raf = requestAnimationFrame(() => this.frame());
    else this.raf = 0;
  }

  draw(now) {
    const { ctx, dpr } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, -window.scrollX * dpr, -window.scrollY * dpr);
    for (const r of this.ripples) {
      const age = now - r.born;
      const fade = Math.pow(1 - age / LIFE, 1.6) * r.strength;
      const R = age * SPEED;
      // soft lit disc right at the tap
      if (age < 0.35) {
        const g = ctx.createRadialGradient(r.x, r.y, 0, r.x, r.y, 26 + age * 90);
        g.addColorStop(0, `rgba(${this.ringColor},${0.22 * (1 - age / 0.35) * r.strength})`);
        g.addColorStop(1, `rgba(${this.ringColor},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(r.x, r.y, 26 + age * 90, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let k = 0; k < 3; k++) {
        const rr = R - k * 16;
        if (rr <= 2) continue;
        ctx.beginPath();
        ctx.arc(r.x, r.y, rr, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${this.ringColor},${(0.34 - k * 0.1) * fade})`;
        ctx.lineWidth = 2.2 - k * 0.6;
        ctx.stroke();
      }
    }
  }

  bob(now) {
    const vy = window.scrollY;
    const vh = window.innerHeight;
    for (const c of this.cells) {
      if (c.y < vy - 120 || c.y > vy + vh + 120) {
        if (c.lifted) { c.el.style.removeProperty('--bob'); c.lifted = false; }
        continue;
      }
      let d = 0;
      for (const r of this.ripples) {
        const age = now - r.born;
        const dist = Math.hypot(c.x - r.x, c.y - r.y);
        const off = dist - age * SPEED;
        if (Math.abs(off) > WIDTH * 3) continue;
        const env = Math.exp(-(off * off) / (2 * WIDTH * WIDTH));
        const decay = Math.pow(1 - age / LIFE, 1.4) / (1 + dist / 380);
        d += Math.cos(off * 0.11) * env * decay * r.strength;
      }
      if (Math.abs(d) > 0.02) {
        c.el.style.setProperty('--bob', `${(-d * BOB).toFixed(2)}px`);
        c.lifted = true;
      } else if (c.lifted) {
        c.el.style.removeProperty('--bob');
        c.lifted = false;
      }
    }
  }
}
