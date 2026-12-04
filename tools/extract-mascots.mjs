// Re-draws Orca's bot mascots as PNG into assets/mascots/ and writes src/mascots.ts, from the Orca
// that is installed on this machine. Run it again after an Orca update:
//   node tools/extract-mascots.mjs [--orca <Orca's resources folder>] [--size 48]
//
// Only reads Orca: app.asar is opened read-only with @electron/asar, nothing is written there.
// How Orca draws a bot's avatar (renderer bundle, BotAvatar-*.js):
//   - bot.json `"avatar": "mascot:<ID>"` picks out/renderer/assets/<ID>-<hash>.svg (a map
//     `{A1:new URL(`A1-….svg`),…}` in BotAvatar-*.js);
//   - the SVG's square background is `fill:var(--avatar-bg,#b3dbf4)`; Orca puts bot.json's
//     `avatarColor` there (one of a fixed palette, the first one being the default), and turns the
//     mascot's outline on (`var(--avatar-rim,0)` → 1) when that colour is dark (luminance < .18);
//   - the avatar box is a rounded square (24 px, `rounded-md` = 8 px).
// The panel's Image takes plugin PNG files only (no SVG, no data: URLs, no colour props), so
// every mascot is drawn once per palette colour: assets/mascots/<ID>-<rrggbb>.png.
// Needs Node 18+ and npm; @resvg/resvg-js and @electron/asar are installed into a temp folder.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'assets', 'mascots')
const OUT_TS = join(ROOT, 'src', 'mascots.ts')
const DEPS = { '@resvg/resvg-js': '2.6.2', '@electron/asar': '3.2.17' }
// Used only if the palette cannot be found in the bundle (Orca 1.4.288's values).
const FALLBACK_PALETTE = ['#b3dbf4', '#ffffff', '#c9b8e8', '#f4c4cf', '#f8cfa8', '#f6e3a1', '#c5dfb5', '#b5e3d8', '#8fa3b8', '#3a3f4b', '#1f2126']

function arg(name, fallback) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

function defaultResources() {
  const candidates = []
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
    candidates.push(join(local, 'Programs', 'orca', 'resources'))
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Orca.app/Contents/Resources', join(homedir(), 'Applications', 'Orca.app', 'Contents', 'Resources'))
  } else {
    candidates.push('/opt/Orca/resources', '/usr/lib/orca/resources')
  }
  return candidates.find((c) => existsSync(join(c, 'app.asar')))
}

function loadDeps() {
  const dir = join(tmpdir(), 'orca-mascot-tools')
  const req = createRequire(join(dir, 'package.json'))
  const missing = Object.keys(DEPS).filter((name) => {
    try {
      req.resolve(name)
      return false
    } catch {
      return true
    }
  })
  if (missing.length) {
    mkdirSync(dir, { recursive: true })
    if (!existsSync(join(dir, 'package.json'))) writeFileSync(join(dir, 'package.json'), '{"private":true}\n')
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    console.log(`installing ${missing.join(', ')} into ${dir}`)
    execFileSync(npm, ['install', '--no-audit', '--no-fund', '--prefix', dir, ...Object.entries(DEPS).map(([n, v]) => `${n}@${v}`)], {
      stdio: 'inherit',
      shell: process.platform === 'win32'
    })
  }
  return { Resvg: req('@resvg/resvg-js').Resvg, asar: req('@electron/asar') }
}

/** 0..1 relative luminance, as Orca computes it to decide on the outline. */
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function main() {
  const resources = arg('--orca', defaultResources())
  if (!resources || !existsSync(join(resources, 'app.asar'))) {
    console.error('Orca not found; pass --orca <folder that holds app.asar>')
    process.exit(1)
  }
  const size = Number(arg('--size', '48'))
  const archive = join(resources, 'app.asar')
  const { Resvg, asar } = loadDeps()

  const entries = asar.listPackage(archive).map((f) => f.split(/[\\/]/).filter(Boolean).join('/'))
  const read = (rel) => asar.extractFile(archive, rel.split('/').join(sep)).toString('utf8')
  const assets = entries.filter((f) => f.startsWith('out/renderer/assets/'))
  const version = JSON.parse(read('package.json')).version ?? 'unknown'

  // id → SVG file, from the avatar module.
  const avatarJs = assets.find((f) => /\/BotAvatar-[^/]*\.js$/.test(f))
  if (!avatarJs) throw new Error('BotAvatar-*.js not found in the renderer bundle')
  const svgById = new Map()
  for (const m of read(avatarJs).matchAll(/([A-Z][0-9]+):new URL\(`([^`]+\.svg)`/g)) svgById.set(m[1], m[2])
  if (!svgById.size) throw new Error(`no mascot map in ${avatarJs}`)

  // The colour palette: `x=`#b3dbf4`,y=[x,`#ffffff`,…]` somewhere in the renderer bundle.
  let palette = null
  for (const f of assets.filter((a) => a.endsWith('.js'))) {
    const m = read(f).match(/([\w$]+)=`(#[0-9a-f]{6})`,[\w$]+=\[\1((?:,`#[0-9a-f]{6}`)+)\]/)
    if (m) {
      palette = [m[2], ...[...m[3].matchAll(/#[0-9a-f]{6}/g)].map((x) => x[0])]
      break
    }
  }
  if (!palette) {
    console.warn('palette not found in the bundle; using the known one')
    palette = FALLBACK_PALETTE
  }

  rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })
  const radius = (128 / 3).toFixed(2) // 8 px of a 24 px box
  const ids = [...svgById.keys()].sort()
  let bytes = 0
  for (const id of ids) {
    const source = read(`out/renderer/assets/${svgById.get(id)}`)
    if (!/var\(--avatar-bg,#[0-9a-f]{6}\)/.test(source)) throw new Error(`${id}: no --avatar-bg in the SVG`)
    for (const color of palette) {
      let svg = source
        .replace(/var\(--avatar-bg,#[0-9a-f]{6}\)/g, color)
        .replace(/var\(--avatar-rim,0\)/g, luminance(color) < 0.18 ? '1' : '0')
      // Clip to Orca's rounded square.
      const open = svg.indexOf('>', svg.indexOf('<svg')) + 1
      const close = svg.lastIndexOf('</svg>')
      svg =
        svg.slice(0, open) +
        `<clipPath id="orca-plugin-round"><rect width="128" height="128" rx="${radius}" ry="${radius}"/></clipPath>` +
        `<g clip-path="url(#orca-plugin-round)">` +
        svg.slice(open, close) +
        '</g></svg>'
      const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()
      writeFileSync(join(OUT_DIR, `${id}-${color.slice(1)}.png`), png)
      bytes += png.length
    }
  }

  writeFileSync(
    OUT_TS,
    `// Generated by tools/extract-mascots.mjs from Orca ${version}; do not edit by hand.
// Orca's bot mascots (bot.json \`"avatar": "mascot:<ID>"\`) and the avatar background colours
// (bot.json \`"avatarColor"\`; the first is Orca's default). Each pair is drawn as
// assets/mascots/<ID>-<rrggbb>.png.
export const MASCOT_SOURCE_VERSION = ${JSON.stringify(version)}
export const MASCOT_IDS: readonly string[] = ${JSON.stringify(ids)}
export const AVATAR_COLORS: readonly string[] = ${JSON.stringify(palette)}
export const DEFAULT_AVATAR_COLOR = AVATAR_COLORS[0]
`
  )
  const count = readdirSync(OUT_DIR).length
  console.log(`Orca ${version}: ${ids.length} mascots × ${palette.length} colours = ${count} PNG (${Math.round(bytes / 1024)} KiB) → assets/mascots/`)
  console.log(`mascots: ${ids.join(' ')}`)
  console.log(`colours: ${palette.join(' ')}`)
}

main()
