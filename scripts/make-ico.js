const fs = require('fs');
const path = require('path');
const pngToIcoMod = require('png-to-ico');
const pngToIco = typeof pngToIcoMod === 'function' ? pngToIcoMod : pngToIcoMod.default;

const assets = path.join(__dirname, '..', 'assets');
const sizes = [16, 24, 32, 48, 64, 128, 256];
const inputs = sizes.map((s) => path.join(assets, `icon_${s}.png`));

for (const p of inputs) {
  if (!fs.existsSync(p)) {
    console.error('missing:', p);
    process.exit(1);
  }
}

pngToIco(inputs)
  .then((buf) => {
    const out = path.join(assets, 'icon.ico');
    fs.writeFileSync(out, buf);
    console.log(`wrote ${out} (${buf.length} bytes)`);
  })
  .catch((e) => {
    console.error('ico build fail:', e);
    process.exit(1);
  });
