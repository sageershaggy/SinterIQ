import type { Choices } from './preferences';
import { snowBurst } from './burst';

// Replace yesterday's record instead of accumulating one key per day.
export function dailySnowman(account: number, date: Date) {
  const key = 'imt_snowman_v1:' + account;
  const day = date.toDateString();
  let count = 0;
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (
      saved?.day === day &&
      Number.isInteger(saved.count) &&
      saved.count >= 0 &&
      saved.count <= 100
    )
      count = saved.count;
  } catch {
    // A blocked store or broken record starts a fresh snowman.
  }
  function save(next: number) {
    count = next;
    try {
      window.localStorage.setItem(key, JSON.stringify({ day, count }));
    } catch {
      // Keep playing in memory.
    }
  }
  return {
    get count() {
      return count;
    },
    catchFlake() {
      if (count < 100) save(count + 1);
    },
    reset() {
      save(0);
    },
  };
}

function grow(man: HTMLButtonElement, count: number) {
  for (const part of man.querySelectorAll<SVGElement>('[data-part]')) {
    const [from, to] = part.dataset.part!.split(',').map(Number);
    part.style.setProperty(
      '--grow',
      String(Math.max(0, Math.min(1, (count - from) / (to - from)))),
    );
  }
  man.querySelector('[data-caught]')!.textContent =
    count === 100
      ? 'Built! Click to burst it'
      : count
        ? count + ' of 100 flakes'
        : 'Move the mouse to catch snow';
  man.classList.toggle('built', count === 100);
}

function crystal(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, turn: number) {
  ctx.lineWidth = 1.3;
  for (let k = 0; k < 6; k++) {
    const a = turn + (k * Math.PI) / 3;
    const px = x + Math.cos(a) * size * 0.6,
      py = y + Math.sin(a) * size * 0.6;
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * size, y + Math.sin(a) * size);
    for (const side of [-0.8, 0.8]) {
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(a + side) * size * 0.35, py + Math.sin(a + side) * size * 0.35);
    }
  }
  ctx.stroke();
}

function layer(canvas: HTMLCanvasElement, rail: boolean, heavy: boolean) {
  const ctx = canvas.getContext('2d');
  const flakes = Array.from({ length: (rail ? 40 : 100) * (heavy ? 1 : 0.6) }, (_, i) => {
    const depth = [0.22, 0.48, 0.76, 1][i % 4];
    return {
      x: Math.random(),
      y: Math.random(),
      phase: Math.random() * Math.PI * 2,
      depth,
      r: 1.1 + depth * (1.7 + Math.random() * 1.1),
      speed: 9 + depth * (16 + Math.random() * 17),
    };
  });
  return {
    canvas,
    ctx,
    rail,
    flakes,
    width: 0,
    height: 0,
    puffs: [] as { x: number; y: number; born: number }[],
  };
}

// Both canvases share a clock and pointer. No React state changes on a frame or a catch.
export function startSnow(
  sky: HTMLCanvasElement,
  rail: HTMLCanvasElement,
  man: HTMLButtonElement,
  progress: ReturnType<typeof dailySnowman>,
  snow: Exclude<Choices['snow'], 'off'>,
  fireworkIcon: SVGSVGElement | null,
) {
  const layers = [layer(sky, false, snow === 'heavy'), layer(rail, true, snow === 'heavy')];
  grow(man, progress.count);
  const pointer = { x: 0, y: 0, moved: -Infinity };
  const burst = snowBurst(man, () => {
    pointer.moved = -Infinity;
    progress.reset();
    grow(man, 0);
  });
  function throwSnow() {
    if (!document.hidden && !reduced.matches) burst.start(progress.count);
  }
  function move(e: PointerEvent) {
    if (e.pointerType === 'mouse')
      Object.assign(pointer, { x: e.clientX, y: e.clientY, moved: performance.now() });
  }
  let last = 0,
    frame = 0;
  function draw(time: number) {
    const dt = Math.min(0.05, (time - last) / 1000);
    last = time;
    const active = time - pointer.moved < 250;
    const light = document.documentElement.dataset.theme !== 'dark';
    for (const { canvas, ctx, rail, flakes, width, height, puffs } of layers) {
      if (!ctx || !width || !height) continue;
      ctx.clearRect(0, 0, width, height);
      const box = active ? canvas.getBoundingClientRect() : null;
      ctx.fillStyle = ctx.strokeStyle = '#fff';
      ctx.lineCap = 'round';
      for (const f of flakes) {
        f.y = (f.y + (dt * f.speed) / height) % 1;
        f.x = (f.x + (dt * (4 + Math.sin(time / 1700 + f.phase) * f.speed * 0.39)) / width + 1) % 1;
        if (box) {
          const dx = pointer.x - box.left - f.x * width,
            dy = pointer.y - box.top - f.y * height;
          const near = Math.hypot(dx, dy);
          if (near < 22) {
            puffs.push({ x: f.x * width, y: f.y * height, born: time });
            f.x = Math.random();
            f.y = 0;
            if (!burst.active && progress.count < 100) {
              progress.catchFlake();
              grow(man, progress.count);
            }
            continue;
          }
          if (near < 170) {
            const pull = (dt * 420 * (1 - near / 170)) / near;
            f.x += (dx * pull) / width;
            f.y += (dy * pull) / height;
          }
        }
        ctx.globalAlpha = rail
          ? 0.12 + f.depth * 0.3
          : light
            ? 0.55 + f.depth * 0.45
            : 0.4 + f.depth * 0.5;
        ctx.beginPath();
        if (f.depth === 1) crystal(ctx, f.x * width, f.y * height, f.r * 2, f.phase + time / 4000);
        else {
          ctx.arc(f.x * width, f.y * height, f.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      while (puffs.length && time - puffs[0].born > 420) puffs.shift();
      for (const puff of puffs) {
        const age = (time - puff.born) / 420;
        ctx.globalAlpha = 0.8 * (1 - age);
        for (let k = 0; k < 6; k++) {
          ctx.beginPath();
          ctx.arc(
            puff.x + Math.cos((k * Math.PI) / 3) * 18 * age,
            puff.y + Math.sin((k * Math.PI) / 3) * 18 * age,
            1.6,
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
      }
    }
    burst.draw(time);
    frame = requestAnimationFrame(draw);
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce), print');
  let firework: Animation | undefined;
  function celebrate(event: Event) {
    if (!fireworkIcon || document.hidden || reduced.matches) return;
    const box = (
      event as CustomEvent<HTMLInputElement | undefined>
    ).detail?.getBoundingClientRect();
    fireworkIcon.style.left = box?.width ? box.left + box.width / 2 + 'px' : '50%';
    fireworkIcon.style.top = box?.height ? box.top + box.height / 2 + 'px' : '20%';
    firework?.cancel();
    firework = fireworkIcon.animate(
      [
        { opacity: 0, transform: 'scale(.15)' },
        { opacity: 1, offset: 0.17 },
        { opacity: 0.86, offset: 0.55 },
        { opacity: 0, transform: 'translateY(5px) scale(1)' },
      ],
      { duration: 720, easing: 'ease-out' },
    );
  }
  function refresh() {
    cancelAnimationFrame(frame);
    const running = !document.hidden && !reduced.matches;
    sky.toggleAttribute('data-running', running);
    if (!running) {
      burst.stop();
      firework?.cancel();
      return;
    }
    // A touch screen has no pointer to catch snow with, so there is nothing to get ready.
    if (!window.matchMedia('(hover: none)').matches) burst.prepare();
    const scale = Math.min(2, window.devicePixelRatio);
    for (const field of layers) {
      const { canvas, ctx } = field;
      field.width = canvas.clientWidth;
      field.height = canvas.clientHeight;
      canvas.width = field.width * scale;
      canvas.height = field.height * scale;
      ctx?.scale(scale, scale);
    }
    last = performance.now();
    frame = requestAnimationFrame(draw);
  }
  const observer = new ResizeObserver(refresh);
  for (const { canvas } of layers) observer.observe(canvas);
  reduced.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pointermove', move, { passive: true });
  man.addEventListener('click', throwSnow);
  if (fireworkIcon) window.addEventListener('imt-task-completed', celebrate);
  refresh();
  return () => {
    observer.disconnect();
    sky.removeAttribute('data-running');
    reduced.removeEventListener('change', refresh);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('pointermove', move);
    man.removeEventListener('click', throwSnow);
    window.removeEventListener('imt-task-completed', celebrate);
    cancelAnimationFrame(frame);
    burst.stop();
    firework?.cancel();
  };
}
