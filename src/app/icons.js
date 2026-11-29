const SIZE = 32;
const COLOURS = { on: [46, 160, 67], off: [128, 134, 142], problem: [209, 52, 56] };

/** A round tray icon: green On, grey Off, red when access could not be closed. */
export function trayIcon(nativeImage, kind) {
  const [red, green, blue] = COLOURS[kind];
  const pixels = Buffer.alloc(SIZE * SIZE * 4);
  const middle = (SIZE - 1) / 2;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const distance = Math.hypot(x - middle, y - middle);
      const alpha = Math.max(0, Math.min(1, SIZE / 2 - 1 - distance));
      const ring = distance < 5 ? 255 : null; // white centre
      // Windows bitmaps are blue, green, red, alpha, with colours multiplied by alpha.
      pixels.set(
        [ring ?? blue, ring ?? green, ring ?? red, 255].map((value) => Math.round(value * alpha)),
        (y * SIZE + x) * 4,
      );
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: SIZE, height: SIZE });
}
