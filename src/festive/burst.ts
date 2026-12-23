// Clicking the snowman throws its snow at the screen, as if at a window. Each clump lands, sticks, then slips, turns
// to water and runs off in its own time. The number of clumps follows the flakes collected, with the page between them.
const between = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => n * n * (3 - 2 * n);
function clump() {
  // One splat of snow, drawn once as snow and once as water, 400px square: an uneven body with thrown fingers and crumbs.
  const wave = [between(0, 6.28), between(0, 6.28), between(0, 6.28)];
  const fingers = Array.from({ length: Math.round(between(7, 11)) }, () => ({
    a: between(0, 6.28),
    long: between(0.1, 0.42),
    wide: between(0.06, 0.15),
  }));
  const points = Array.from({ length: 150 }, (_, i) => {
    const a = (i * 6.2832) / 150;
    let r =
      1 +
      0.13 * Math.sin(2 * a + wave[0]) +
      0.08 * Math.sin(5 * a + wave[1]) +
      0.035 * Math.sin(13 * a + wave[2]) +
      between(-0.025, 0.025);
    for (const f of fingers) {
      const off = Math.atan2(Math.sin(a - f.a), Math.cos(a - f.a));
      r += f.long * Math.exp((-off * off) / (2 * f.wide * f.wide));
    }
    return [200 + Math.cos(a) * r * 88, 200 + Math.sin(a) * r * 82];
  });
  const shape = new Path2D();
  points.forEach(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % 150];
    if (!i) shape.moveTo((x + nx) / 2, (y + ny) / 2);
    else shape.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
  });
  shape.closePath();
  for (const f of fingers)
    for (let k = 0; k < 4; k++) {
      const d = 88 * (1 + f.long) + between(2, 42),
        a = f.a + between(-0.12, 0.12),
        r = between(1.2, 6.5) * (1 - k * 0.15);
      const x = 200 + Math.cos(a) * d,
        y = 200 + Math.sin(a) * d;
      shape.moveTo(x + r, y);
      shape.ellipse(x, y, r * 1.25, r * 0.85, a, 0, 6.2832);
    }
  return ['snow', 'water'].map((kind) => {
    const c = document.createElement('canvas');
    c.width = c.height = 400;
    const g = c.getContext('2d');
    if (!g) return c;
    g.fillStyle = kind === 'snow' ? '#f7fafc' : 'rgba(150,200,226,.4)';
    g.fill(shape);
    g.globalCompositeOperation = 'source-atop';
    g.lineJoin = 'round';
    // Shade the lower right rim, light the upper left one, so it stands off the page.
    const rim = (colour: string, dx: number, dy: number) => {
      g.save();
      g.translate(dx, dy);
      g.strokeStyle = colour;
      for (const w of [46, 34, 24, 15, 8]) {
        g.lineWidth = w;
        g.stroke(shape);
      }
      g.restore();
    };
    if (kind === 'snow') {
      rim('rgba(120,163,192,.13)', 7, 9);
      rim('rgba(255,255,255,.32)', -9, -11);
      for (let i = 0; i < 46; i++) {
        // Packed lumps, small and close to each other.
        const a = between(0, 6.28),
          d = 92 * Math.sqrt(Math.random()),
          x = 200 + Math.cos(a) * d,
          y = 200 + Math.sin(a) * d,
          r = between(6, 19);
        g.fillStyle = 'rgba(134,173,199,.17)';
        g.beginPath();
        g.ellipse(x + r * 0.2, y + r * 0.28, r, r * 0.8, a, 0, 7);
        g.fill();
        g.fillStyle = 'rgba(255,255,255,.6)';
        g.beginPath();
        g.ellipse(x, y, r * 0.92, r * 0.72, a, 0, 7);
        g.fill();
      }
      for (let i = 0; i < 900; i++) {
        g.fillStyle = i % 3 ? 'rgba(255,255,255,.95)' : 'rgba(112,154,184,.3)';
        g.fillRect(between(40, 360), between(40, 360), between(0.8, 2.4), between(0.8, 2.4));
      }
      g.globalCompositeOperation = 'destination-over';
      g.shadowColor = 'rgba(24,58,84,.45)';
      g.shadowBlur = 11;
      g.shadowOffsetX = 2;
      g.shadowOffsetY = 5;
      g.fillStyle = '#c6dae6';
      g.fill(shape);
    } else {
      rim('rgba(74,142,186,.1)', 5, 7);
      rim('rgba(255,255,255,.16)', -7, -9);
    }
    return c;
  });
}

type Splat = {
  x: number;
  y: number;
  kind: ReturnType<typeof clump>;
  size: number;
  spin: number;
  arc: number;
  throwAt: number;
  fly: number;
  melt: number;
  last: number;
  slip: number;
};

export function snowBurst(man: HTMLButtonElement, reset: () => void) {
  const kinds: ReturnType<typeof clump>[] = [];
  let cancelIdle: (() => void) | undefined;
  let paint: ((now: number) => void) | undefined;
  // Splats are drawn while the page is idle, so a click only has to move them.
  function prepare() {
    if (cancelIdle || kinds.length >= 7) return;
    const draw = () => {
      cancelIdle = undefined;
      kinds.push(clump());
      prepare();
    };
    if (window.requestIdleCallback && window.cancelIdleCallback) {
      const id = window.requestIdleCallback(draw);
      cancelIdle = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(draw, 60);
      cancelIdle = () => window.clearTimeout(id);
    }
  }

  let finish: (() => void) | undefined;
  function start(caught: number) {
    if (paint || !caught) return;
    const amount = Math.min(1, caught / 100);
    const from = man.querySelector('svg')!.getBoundingClientRect();
    const ox = from.x + from.width / 2,
      oy = from.y + from.height * 0.6;
    const W = window.innerWidth,
      H = window.innerHeight,
      scale = Math.min(2, window.devicePixelRatio);
    const view = document.createElement('canvas');
    view.className = 'festive-splats';
    view.setAttribute('aria-hidden', 'true');
    view.width = W * scale;
    view.height = H * scale;
    const v = view.getContext('2d');
    if (!v) return;
    document.body.append(view);
    man.classList.remove('built');
    man.classList.add('gone');

    while (kinds.length < 3) kinds.push(clump());
    const total = Math.max(2, Math.round(36 * amount)),
      unit = Math.sqrt((W * H) / 36);
    // Little snow stays near the snowman, a full one reaches every corner.
    const far = Math.max(Math.hypot(ox, oy), Math.hypot(W - ox, oy), Math.hypot(W - ox, H - oy)),
      reach = far * (0.3 + 0.7 * amount);
    const clumps: Splat[] = [];
    for (let n = 0; n < total; n++) {
      let best,
        gap = -1;
      for (let k = 0; k < 24; k++) {
        const x = between(0, W),
          y = between(0, H * 0.94);
        if (Math.hypot(x - ox, y - oy) > reach) continue;
        const near = Math.min(1e6, ...clumps.map((c) => Math.hypot(c.x - x, c.y - y)));
        if (near > gap) {
          gap = near;
          best = { x, y };
        }
      }
      best ??= { x: clamp(ox / W + between(0, 0.2)) * W, y: clamp(oy / H - between(0, 0.3)) * H };
      const distance = Math.hypot(best.x - ox, best.y - oy) / far;
      const throwAt = between(0, 220) + distance * 260,
        fly = 420 + distance * 380;
      clumps.push({
        ...best,
        kind: kinds[n % kinds.length],
        size: unit * between(1.2, 2.45),
        spin: between(-0.35, 0.35),
        arc: between(40, 150),
        throwAt,
        fly,
        melt: throwAt + fly + between(650, 1700),
        last: between(2300, 3300),
        slip: between(0.12, 0.34) * H,
      });
    }
    // Water runs from the bottom of each clump once it has begun to melt.
    const drops = clumps.flatMap((c) =>
      Array.from({ length: Math.round(between(1.6, 4.4)) }, () => ({
        x: c.x + between(-0.27, 0.27) * c.size,
        y: c.y + between(0.02, 0.2) * c.size,
        r: between(2, 5.5),
        start: c.melt + between(0.12, 0.6) * c.last,
        speed: between(90, 230),
        sway: between(0, 6.28),
      })),
    );
    const powder = Array.from({ length: Math.round(30 + 150 * amount) }, () => {
      const a = Math.atan2(H * 0.4 - oy, W * 0.5 - ox) + between(-1.3, 1.3),
        s = between(0.15, 1) * reach;
      return {
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        r: between(1, 3.4),
        life: between(900, 1900),
      };
    });
    const END = Math.max(
      ...clumps.map((c) => c.melt + c.last),
      ...drops.map((d) => d.start + 1900),
    );
    let t = 0,
      before: number | undefined;
    const end = () => {
      window.removeEventListener('keydown', skip);
      window.removeEventListener('resize', end);
      view.remove();
      paint = finish = undefined;
      reset();
      man.classList.remove('gone');
    };
    finish = end;
    const skip = (e: KeyboardEvent) => {
      if (e.key === 'Escape') end();
    };
    window.addEventListener('keydown', skip);
    window.addEventListener('resize', end);

    paint = (now) => {
      // A slow frame slows the snow down for a moment, it never makes it jump.
      if (before !== undefined) t += Math.min(34, now - before);
      before = now;
      if (t > END || document.hidden) return end();
      v.setTransform(scale, 0, 0, scale, 0, 0);
      v.clearRect(0, 0, W, H);
      v.fillStyle = '#fff';
      for (const p of powder) {
        const age = t / p.life;
        if (age >= 1) continue;
        const out = 1 - (1 - age) ** 3;
        v.globalAlpha = 0.9 * (1 - age);
        v.beginPath();
        v.arc(ox + p.vx * out, oy + p.vy * out + 130 * age * age, p.r, 0, 7);
        v.fill();
      }
      for (const d of drops) {
        const age = (t - d.start) / 1900;
        if (age <= 0 || age >= 1) continue;
        const y = d.y + d.speed * 1.9 * (age * 0.35 + age * age * 1.5),
          x = d.x + Math.sin(y / 60 + d.sway) * 2.5;
        const tail = Math.min(y - d.y, 130),
          fade = clamp(age * 8) * clamp((1 - age) * 3);
        const trail = v.createLinearGradient(0, y - tail, 0, y);
        trail.addColorStop(0, 'rgba(120,180,212,0)');
        trail.addColorStop(1, 'rgba(98,163,202,.5)');
        v.globalAlpha = fade;
        v.strokeStyle = trail;
        v.lineWidth = d.r;
        v.lineCap = 'round';
        v.beginPath();
        v.moveTo(d.x, y - tail);
        v.lineTo(x, y);
        v.stroke();
        v.fillStyle = 'rgba(88,154,196,.78)';
        v.beginPath();
        v.ellipse(x, y, d.r, d.r * 1.4, 0, 0, 7);
        v.fill();
        v.fillStyle = 'rgba(255,255,255,.85)';
        v.beginPath();
        v.arc(x - d.r * 0.3, y - d.r * 0.45, d.r * 0.28, 0, 7);
        v.fill();
      }
      for (const c of clumps) {
        const f = clamp((t - c.throwAt) / c.fly);
        if (!f) continue;
        const m = clamp((t - c.melt) / c.last);
        if (m >= 1) continue;
        const go = 1 - (1 - f) ** 2.2;
        // A soft give on landing, then a slow slide that gathers speed.
        const since = Math.max(0, t - c.throwAt - c.fly),
          give = f < 1 ? 0 : Math.exp(-since / 130) * Math.sin(since / 62) * 0.09;
        const slide = m * m * c.slip,
          x = ox + (c.x - ox) * go,
          y = oy + (c.y - oy) * go - Math.sin(f * Math.PI) * c.arc + slide;
        const grown = c.size * (0.12 + 0.88 * ease(f)),
          melt = ease(m);
        v.save();
        v.translate(x, y);
        v.scale(1 + give - melt * 0.55, 1 - give + melt * 0.25);
        v.rotate(c.spin * (1.6 - 0.6 * go));
        v.globalAlpha = clamp(m * 3) * (1 - ease(clamp((m - 0.45) / 0.55)));
        v.drawImage(c.kind[1], -grown / 2, -grown / 2, grown, grown);
        v.globalAlpha = 1 - ease(clamp(m / 0.72));
        v.drawImage(c.kind[0], -grown / 2, -grown / 2, grown, grown);
        v.restore();
      }
      v.globalAlpha = 1;
    };
  }

  return {
    get active() {
      return !!paint;
    },
    prepare,
    start,
    draw(now: number) {
      paint?.(now);
    },
    stop() {
      cancelIdle?.();
      cancelIdle = undefined;
      finish?.();
    },
  };
}
