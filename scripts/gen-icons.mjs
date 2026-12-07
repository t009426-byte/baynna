// Builds every icon / logo asset in public/ from the master logo (scripts/assets/logo.jpg).
// usage: npm run gen:icons
import sharp from 'sharp'
import { fileURLToPath } from 'node:url'

const src = fileURLToPath(new URL('./assets/logo.jpg', import.meta.url))
const out = (f) => fileURLToPath(new URL('../public/' + f, import.meta.url))
const BG = '#13023a' // the logo's own background colour (sampled from its edges)
const logo = (px) => sharp(src).resize(px, px, { kernel: 'lanczos3' })

// in-app logo (shown up to ~160 CSS px, so 512 covers 3x screens)
await logo(512).webp({ quality: 90 }).toFile(out('logo-512.webp'))
await logo(160).webp({ quality: 90 }).toFile(out('logo-160.webp'))

// browser tab + home-screen icons. The artwork already sits inside the
// maskable safe zone (central 80% circle) on a full-bleed background.
await logo(48).png().toFile(out('favicon-48.png'))
await logo(180).png().toFile(out('apple-touch-icon.png'))
await logo(192).png().toFile(out('pwa-192.png'))
await logo(512).png().toFile(out('pwa-512.png'))
await logo(512).png().toFile(out('pwa-maskable-512.png'))

// link preview (WhatsApp / X / iMessage): 1200×630. The sides are a blurred, darkened
// copy of the logo and the logo's edges are feathered, so there is no visible seam.
const fade = Buffer.from(`<svg width="630" height="630"><defs><radialGradient id="g" r="0.5">
  <stop offset="0.78" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
  </radialGradient></defs><rect width="630" height="630" fill="url(#g)"/></svg>`)
const mark = await logo(630).ensureAlpha().composite([{ input: fade, blend: 'dest-in' }]).png().toBuffer()
const ambient = await sharp(src).resize(1200, 630, { fit: 'cover' }).blur(40).modulate({ brightness: 0.8 }).png().toBuffer()
await sharp({ create: { width: 1200, height: 630, channels: 3, background: BG } })
  .composite([{ input: ambient }, { input: mark, gravity: 'center' }])
  .jpeg({ quality: 86, mozjpeg: true })
  .toFile(out('og-image.jpg'))

console.log('icons ok')
