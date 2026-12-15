export type Hsv = { hue: number; saturation: number; value: number };

function srgbChannels(hex: string) {
  const digits = hex.replace(/^#/, "");
  const rgb = digits.length <= 4 ? digits.replace(/./g, "$&$&") : digits;
  return [0, 2, 4].map((offset) => parseInt(rgb.slice(offset, offset + 2), 16) / 255);
}

export function toHsv(hex: string): Hsv {
  const [red, green, blue] = srgbChannels(hex);
  const value = Math.max(red, green, blue);
  const chroma = value - Math.min(red, green, blue);
  if (!chroma) return { hue: 0, saturation: 0, value };
  const sector = value === red ? (green - blue) / chroma
    : value === green ? (blue - red) / chroma + 2 : (red - green) / chroma + 4;
  return { hue: (sector * 60 + 360) % 360, saturation: chroma / value, value };
}

export function luminance(hex: string) {
  const [red, green, blue] = srgbChannels(hex).map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function readableMuted(muted: string, foreground: string, surface: string) {
  const background = luminance(surface);
  const contrast = (color: string) => {
    const light = luminance(color);
    return (Math.max(light, background) + 0.05) / (Math.min(light, background) + 0.05);
  };
  if (contrast(muted) >= 4.5) return muted;
  const preferred = srgbChannels(muted);
  const text = srgbChannels(foreground);
  for (let step = 1; step < 10; step++) {
    const color = "#" + preferred.map((value, index) =>
      Math.round((value + (text[index] - value) * step / 10) * 255).toString(16).padStart(2, "0")).join("");
    if (contrast(color) >= 4.5) return color;
  }
  if (contrast(foreground) >= 4.5 || !Number.isFinite(background)) return foreground;
  return contrast("#000000") >= 4.5 ? "#000000" : "#ffffff";
}

export function swatchOutline(fill: string, surface: string): string | undefined {
  const background = luminance(surface);
  const contrastAgainstSurface = (color: number) =>
    (Math.max(color, background) + 0.05) / (Math.min(color, background) + 0.05);
  if (contrastAgainstSurface(luminance(fill)) >= 3) return undefined;
  const neutral = "#767676";
  if (contrastAgainstSurface(luminance(neutral)) >= 3) return neutral;
  return contrastAgainstSurface(0) >= contrastAgainstSurface(1) ? "#000000" : "#FFFFFF";
}

export function toHex({ hue, saturation, value }: Hsv): string {
  function channel(offset: number) {
    const sector = (offset + hue / 60) % 6;
    const level = value * (1 - saturation * Math.max(0, Math.min(sector, 4 - sector, 1)));
    return Math.round(level * 255).toString(16).padStart(2, "0");
  }
  return ("#" + channel(5) + channel(3) + channel(1)).toUpperCase();
}

// Paseo 0.21 exposes surface0–2 to plugins. Match its built-in palettes until surface3 is available.
const chatSurfaces: Record<string, string> = {
  "#ffffff/#f4f4f5": "#e4e4e7", "#181b1a/#272a29": "#434645",
  "#18181b/#27272a": "#3f3f46", "#161820/#252731": "#3c3e4c",
  "#1f1f1e/#2f2d2b": "#4a4745", "#282c34/#383c48": "#4a4f5e",
  "#222222/#2f2e2c": "#42403c", "#000000/#181818": "#303030",
};

export function chatSurface({ surface0, surface2, surface3 }: { surface0: string; surface2: string; surface3?: string }) {
  return surface3 ?? chatSurfaces[(surface0 + "/" + surface2).toLowerCase()] ?? surface2;
}
