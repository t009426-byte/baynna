import sharp from 'sharp'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const svg = readFileSync(new URL('../public/favicon.svg', import.meta.url))
const out = (f) => fileURLToPath(new URL('../public/' + f, import.meta.url))
await sharp(svg, { density: 384 }).resize(192, 192).png().toFile(out('pwa-192.png'))
await sharp(svg, { density: 384 }).resize(512, 512).png().toFile(out('pwa-512.png'))
await sharp(svg, { density: 384 }).resize(180, 180).png().toFile(out('apple-touch-icon.png'))
// maskable: full-bleed background with the mark inside the safe zone
const inner = await sharp(svg, { density: 384 }).resize(380, 380).png().toBuffer()
await sharp({ create: { width: 512, height: 512, channels: 4, background: '#0b0618' } })
  .composite([{ input: inner, gravity: 'center' }]).png().toFile(out('pwa-maskable-512.png'))
console.log('icons ok')
