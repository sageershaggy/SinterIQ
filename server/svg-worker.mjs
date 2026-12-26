import { Resvg } from '@resvg/resvg-js';

// Draws one picture at a time. A fault in the native library ends this process, never the app.
process.on('message', ({ svg, fonts, width, box, enlarge }) => {
  try {
    const options = {
      font: { fontFiles: fonts, loadSystemFonts: false, defaultFontFamily: 'Inter' },
      logLevel: 'off',
    };
    let target = width;
    if (box) {
      const size = new Resvg(svg, options);
      if (!(size.width > 0 && size.height > 0) || size.width > 20_000 || size.height > 20_000)
        return void process.send({});
      const scale = Math.min(enlarge, box.width / size.width, box.height / size.height);
      target = Math.max(1, Math.floor(size.width * scale));
    }
    const image = new Resvg(svg, { ...options, fitTo: { mode: 'width', value: target } }).render();
    if (box && (image.width > box.width || image.height > box.height)) return void process.send({});
    process.send({
      image: { width: image.width, height: image.height, pixels: image.pixels, png: image.asPng() },
    });
  } catch {
    process.send({});
  }
});
process.on('disconnect', () => process.exit());
