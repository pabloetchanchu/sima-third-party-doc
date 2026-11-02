#!/usr/bin/env node
/**
 * Genera snippets MDX con las versiones recomendadas por dominio, leyendo los
 * x-sima-* que deja patch-openapi.js. No editar a mano: se regeneran en cada sync.
 *   snippets/versions-summary.mdx   tabla compacta (intro)
 *   snippets/versions-routes.mdx    rutas recomendadas por dominio (página de versiones)
 *   snippets/version-<slug>.mdx     callout por dominio (guías)
 */
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');
const V = require('./lib/versioning');

const root = path.join(__dirname, '..');
const spec = YAML.parse(fs.readFileSync(path.join(root, 'openapi.yaml'), 'utf8'));
const outDir = path.join(root, 'snippets');
fs.mkdirSync(outDir, { recursive: true });

const HEADER = '{/* Generado por scripts/generate-version-snippets.js — no editar a mano */}\n';
const WRITE = ['post', 'put', 'patch', 'delete'];

const ops = [];
for (const [p, item] of Object.entries(spec.paths)) {
  for (const m of V.METHODS) {
    const op = item[m];
    if (op) ops.push({ method: m, path: p, op, status: op['x-sima-status'], version: op['x-sima-version'], integration: op['x-sima-integration'], domain: op['x-sima-domain'], slug: op['x-sima-slug'] });
  }
}

const label = (o) => (o.integration ? `v${o.version} integración` : `v${o.version}`) + (o.status === 'legacy-only' ? ' legacy' : '');
const color = (o) => (o.status === 'legacy-only' ? 'orange' : o.integration ? 'blue' : 'green');
const badge = (o) => `<Badge color="${color(o)}">${label(o)}</Badge>`;

function badges(list) {
  if (!list.length) return '—';
  const seen = new Map();
  list.forEach((o) => seen.set(label(o), o));
  return [...seen.values()].sort((a, b) => b.version - a.version).map(badge).join(' ');
}

const domains = V.MAP.domains.map((d) => {
  const mine = ops.filter((o) => o.domain === d.name && o.status !== 'deprecated');
  const deprecated = ops.filter((o) => o.domain === d.name && o.status === 'deprecated').length;
  return { ...d, read: mine.filter((o) => o.method === 'get'), write: mine.filter((o) => WRITE.includes(o.method)), all: mine, deprecated };
}).filter((d) => d.all.length);

// deprecados: se cuentan por dominio de origen (x-sima-domain se conserva aunque el tag sea Legacy)
const deprecatedCount = (name) => ops.filter((o) => o.domain === name && o.status === 'deprecated').length;

/* --- resumen --- */
let summary = HEADER + '| Servicio | Lectura | Escritura | Legacy con reemplazo v3 |\n|---|---|---|---|\n';
for (const d of domains) {
  const n = deprecatedCount(d.name);
  summary += `| **${d.name}** | ${badges(d.read)} | ${badges(d.write)} | ${n ? n + (n === 1 ? " endpoint" : " endpoints") : '—'} |\n`;
}
fs.writeFileSync(path.join(outDir, 'versions-summary.mdx'), summary);

/* --- rutas: un acordeón por servicio --- */
const ORDER = ['get', 'post', 'put', 'patch', 'delete'];
const rowOf = (o) => `| \`${o.method.toUpperCase()}\` | \`${o.path}\` | ${badge(o)} |`;
let routes = HEADER + '<AccordionGroup>\n';
for (const d of domains) {
  const rows = [...d.read, ...d.write].sort((x, y) => x.path.localeCompare(y.path) || ORDER.indexOf(x.method) - ORDER.indexOf(y.method));
  routes += `\n<Accordion title="${d.name}">\n\n| Método | Ruta | Versión |\n|---|---|---|\n${rows.map(rowOf).join('\n')}\n\n</Accordion>\n`;
}
routes += '\n</AccordionGroup>\n';
fs.writeFileSync(path.join(outDir, 'versions-routes.mdx'), routes);

/* --- por dominio --- */
for (const d of domains) {
  const byResource = new Map();
  for (const o of d.all) {
    const resource = (V.parsePath(o.path) || {}).resource;
    if (!resource) continue;
    if (!byResource.has(resource)) byResource.set(resource, []);
    byResource.get(resource).push(o);
  }
  const res = [...byResource.entries()]
    .filter(([, resourceOps]) => {
      const hasV3 = resourceOps.some((o) => Number(o.version) === 3 && o.status !== 'legacy-only');
      const hasLegacyOnly = resourceOps.some((o) => o.status === 'legacy-only');
      return hasLegacyOnly && !hasV3;
    })
    .map(([resource]) => resource);
  let body = HEADER + `<Note>\n  **Versiones recomendadas** · Lectura: ${badges(d.read)} · Escritura: ${badges(d.write)}`;
  if (res.length) body += `\n\n  Sin equivalente v3 todavía (legacy): ${res.slice(0, 8).map((r) => `\`${r}\``).join(', ')}${res.length > 8 ? '…' : ''}`;
  body += '\n</Note>\n';
  fs.writeFileSync(path.join(outDir, `version-${d.slug}.mdx`), body);
}
const keep = new Set(domains.map((d) => `version-${d.slug}.mdx`).concat(['versions-summary.mdx', 'versions-routes.mdx']));
for (const f of fs.readdirSync(outDir)) {
  if (/^version-.*\.mdx$/.test(f) && !keep.has(f)) { fs.unlinkSync(path.join(outDir, f)); console.log('snippet obsoleto eliminado: ' + f); }
}
console.log(`snippets generados: ${domains.length} dominios`);
