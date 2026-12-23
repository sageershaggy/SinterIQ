type Rgb = [number, number, number];
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

/** Weighted RGB distance. Shades of one colour, such as a hover state, are under about 60. */
export function near(a: string, b: string) {
  const [p, q] = [channels(a), channels(b)];
  const mean = (p[0] + q[0]) / 512;
  const [r, g, blue] = p.map((v, i) => (v - q[i]) ** 2);
  return Math.sqrt((2 + mean) * r + 4 * g + (3 - mean) * blue) < 60;
}

const neutral = (hex: string) => {
  const rgb = channels(hex);
  const [max, min] = [Math.max(...rgb), Math.min(...rgb)];
  return max - min < 28 || min > 232 || max < 30;
};

export const isDark = (hex: string) => {
  const [r, g, b] = channels(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b < 110;
};

/** Reads one CSS colour. Null when it is not one, or is mostly transparent. */
export function parseColour(value: string): string | null {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)?.[1];
  if (hex) {
    const full = hex.length < 5 ? [...hex].map((c) => c + c).join('') : hex;
    return full.length === 8 && parseInt(full.slice(6), 16) < 128 ? null : '#' + full.slice(0, 6);
  }
  if (text === 'white') return '#ffffff';
  if (text === 'black') return '#000000';
  const call = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(text);
  const parts = call?.[2].match(/-?[\d.]+%?/g);
  if (!call || !parts || parts.length < 3) return null;
  const number = (part: string, whole: number) =>
    part.endsWith('%') ? (parseFloat(part) / 100) * whole : parseFloat(part);
  if (parts[3] && number(parts[3], 1) < 0.5) return null;
  let rgb: number[];
  if (call[1] === 'rgb') rgb = parts.slice(0, 3).map((part) => number(part, 255));
  else {
    const [h, s, l] = [parseFloat(parts[0]), parseFloat(parts[1]) / 100, parseFloat(parts[2]) / 100];
    const f = (n: number) => {
      const k = (((n + h / 30) % 12) + 12) % 12;
      return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    };
    rgb = [f(0), f(8), f(4)];
  }
  if (!rgb.every(Number.isFinite)) return null;
  return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

/** The strongest colours, without greys and with close shades merged. */
export function brandColours(weights: Iterable<[string, number]>, limit = 5): string[] {
  const groups: { hex: string; weight: number }[] = [];
  const ranked = [...weights].filter(([hex]) => !neutral(hex)).sort((a, b) => b[1] - a[1]);
  for (const [hex, weight] of ranked.slice(0, 300)) {
    const group = groups.find((g) => near(g.hex, hex));
    if (group) group.weight += weight;
    else groups.push({ hex, weight });
  }
  return groups
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit)
    .map((g) => g.hex);
}
