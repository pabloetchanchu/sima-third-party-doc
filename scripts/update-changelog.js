#!/usr/bin/env node
/**
 * Compara el openapi.yaml anterior contra el nuevo y agrega una entrada a changelog.mdx
 * con endpoints nuevos, eliminados o recién deprecados.
 *   node scripts/update-changelog.js <spec-anterior> [spec-nuevo=openapi.yaml]
 * Si el spec anterior no fue generado por este pipeline (sin x-sima-status) o no existe,
 * no escribe nada: evita una entrada gigante en la primera corrida.
 */
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');
const V = require('./lib/versioning');

const [prevPath, nextArg] = process.argv.slice(2);
const root = path.join(__dirname, '..');
const nextPath = nextArg || path.join(root, 'openapi.yaml');
const changelogPath = path.join(root, 'changelog.mdx');

function load(p) {
  if (!p || !fs.existsSync(p)) return null;
  const txt = fs.readFileSync(p, 'utf8').trim();
  return txt ? YAML.parse(txt) : null;
}
function index(spec) {
  const m = new Map();
  for (const [p, item] of Object.entries(spec.paths || {}))
    for (const method of V.METHODS)
      if (item[method]) m.set(`${method.toUpperCase()} ${p}`, item[method]);
  return m;
}

const prev = load(prevPath);
const next = load(nextPath);
if (!prev || !next) { console.log('changelog: sin spec anterior, se omite'); process.exit(0); }
const a = index(prev), b = index(next);
if (![...a.values()].some((o) => o['x-sima-status'])) { console.log('changelog: spec anterior sin marcas, se omite (primera corrida)'); process.exit(0); }

const line = (k, o) => `- \`${k}\` — ${o['x-sima-domain']} (v${o['x-sima-version']}${o['x-sima-integration'] ? ' integración' : ''})`;
const added = [], removed = [], deprecated = [];
for (const [k, o] of b) {
  if (!a.has(k)) added.push(line(k, o));
  else if (o['x-sima-status'] === 'deprecated' && a.get(k)['x-sima-status'] !== 'deprecated') deprecated.push(line(k, o));
}
for (const [k, o] of a) if (!b.has(k)) removed.push(line(k, o));

if (!added.length && !removed.length && !deprecated.length) { console.log('changelog: sin cambios de endpoints'); process.exit(0); }

const d = new Date();
const label = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
const tags = [added.length && 'Nuevo', deprecated.length && 'Deprecado', removed.length && 'Eliminado'].filter(Boolean);
const section = (title, list) => (list.length ? `\n**${title}**\n\n${list.join('\n')}\n` : '');
const entry = `<Update label="${label}" description="Cambios en la API" tags={${JSON.stringify(tags)}}>\n${section('Endpoints nuevos', added)}${section('Deprecados (usá la versión más reciente)', deprecated)}${section('Eliminados', removed)}</Update>\n`;

const HEAD = `---\ntitle: "Changelog"\ndescription: "Endpoints nuevos, deprecados y eliminados de la API de Terceros"\n---\n\nEste historial se genera solo: cada vez que cambia la API se agrega una entrada.\n\n`;
let cur = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : HEAD;
const idx = cur.indexOf('<Update');
cur = idx === -1 ? cur.trimEnd() + '\n\n' + entry : cur.slice(0, idx) + entry + '\n' + cur.slice(idx);
fs.writeFileSync(changelogPath, cur);
console.log(`changelog: +${added.length} nuevos, ${deprecated.length} deprecados, ${removed.length} eliminados`);
