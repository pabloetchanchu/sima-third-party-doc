#!/usr/bin/env node
/**
 * Post-procesa openapi.yaml generado desde Postman:
 *  1. Servers (QA + Producción), metadata y securitySchemes.
 *  2. Saca /app_dev.php de los paths y excluye recursos internos (version-map.json).
 *  3. Normaliza IDs numéricos en paths a {id}.
 *  4. Limpia info de debug (stack traces, headers X-Debug-*, X-Powered-By, Server...).
 *  5. Reagrupa por DOMINIO (no por versión), v3 primero.
 *  6. Marca como deprecated lo v1/v2 que tiene reemplazo en una versión superior,
 *     y como "legacy" lo que no tiene reemplazo.
 *  7. Falla si aparece un recurso que no está en scripts/version-map.json.
 *
 * Es idempotente: se puede correr sobre su propia salida.
 */
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');
const V = require('./lib/versioning');

const specPath = path.join(__dirname, '..', 'openapi.yaml');
let yaml = fs.readFileSync(specPath, 'utf8');

/* ---------- 1. info / servers (texto) ---------- */
yaml = yaml.replace(
  /^info:[\s\S]*?^servers:[\s\S]*?(?=^tags:)/m,
  `info:
  title: SIMA Third-Party API
  description: >-
    Referencia completa de la API de Terceros de SIMA. Generada automáticamente
    desde la colección de Postman. Para guías de integración, visitá docs.tp.sima.ag.
  version: 1.0.0
servers:
  - url: https://api.qa.sima.ag
    description: Entorno de pruebas (QA)
  - url: https://api.sima.ag
    description: Producción
`
);

const spec = YAML.parse(yaml);

if (!spec.components || !spec.components.securitySchemes) {
  spec.components = {
    ...(spec.components || {}),
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', description: 'access_token obtenido via POST /api/v2/login' },
      systemId: { type: 'apiKey', in: 'header', name: 'X-SIMA-SYSTEM-ID', description: 'Identificador del sistema integrador (8 para Third-Party API)' },
    },
  };
  spec.security = [{ bearerAuth: [], systemId: [] }];
}

/* ---------- 2/3. paths: normalizar + excluir ---------- */
const DEBUG_HEADERS = ['x-debug-token', 'x-debug-token-link', 'x-powered-by', 'server', 'set-cookie'];
const LEAK = /\/var\/www|Kodear|_profiler|app_dev\.php|ddns\.net|localhost:\d+/;

const ops = []; // { method, path, op, info, domain }
const unmapped = new Set();
const excluded = [];

for (const [rawPath, item] of Object.entries(spec.paths)) {
  const newPath = V.normalizePath(rawPath);
  const info = V.parsePath(newPath);
  if (!info) {
    unmapped.add(`(path sin patrón conocido) ${rawPath}`);
    continue;
  }
  for (const method of V.METHODS) {
    const op = item[method];
    if (!op) continue;
    if (V.MAP.exclude.resources.includes(info.resource) || V.MAP.exclude.pathContains.some((s) => rawPath.includes(s))) {
      excluded.push(`${method.toUpperCase()} ${rawPath}`);
      continue;
    }
    const domain = V.resourceToDomain.get(info.resource);
    if (!domain) {
      unmapped.add(info.resource);
      continue;
    }
    ops.push({ method, path: newPath, op, info, domain, rawPath });
  }
}

if (unmapped.size) {
  console.error('\n✖ Recursos sin dominio en scripts/version-map.json:');
  [...unmapped].forEach((r) => console.error('   - ' + r));
  console.error('Agregalos a un dominio (o a "exclude") y volvé a correr.\n');
  process.exit(1);
}

/* ---------- 6. equivalencias entre versiones ---------- */
const byKey = new Map();
for (const o of ops) {
  const k = V.equivalenceKey(o.method, o.info);
  if (!byKey.has(k)) byKey.set(k, []);
  byKey.get(k).push(o);
}

for (const o of ops) {
  const k = V.equivalenceKey(o.method, o.info);
  const siblings = byKey.get(k);
  const newer = siblings.some((s) => s.info.version > o.info.version);
  const pinned = V.MAP.keepAsRecommended.includes(o.info.resource) && !newer;
  if (newer) o.status = 'deprecated';
  else if (o.info.integration) o.status = 'recommended';
  else if (o.info.version >= Math.max(...siblings.map((s) => s.info.version)) && (o.info.version >= 3 || pinned)) o.status = 'recommended';
  else o.status = 'legacy-only';
  if (pinned) o.status = 'recommended';
}

/* ---------- 4/5. limpiar y reescribir cada operación ---------- */
const missingLabels = new Set();
const NOTE_RE = /^\*\*Versión:\*\*[^\n]*(\n\n|$)/;
const SUFFIX_RE = / · v\d+( integración)?$/;
const STATUS_TEXT = {
  recommended: 'Recomendada',
  deprecated: 'Deprecada — tiene reemplazo en una versión superior',
  'legacy-only': 'Legacy — todavía no tiene equivalente en v3',
};

for (const o of ops) {
  const { op } = o;
  // respuestas: sacar headers y ejemplos con info de debug
  for (const [code, resp] of Object.entries(op.responses || {})) {
    if (resp.headers) {
      for (const h of Object.keys(resp.headers)) if (DEBUG_HEADERS.includes(h.toLowerCase())) delete resp.headers[h];
      if (!Object.keys(resp.headers).length) delete resp.headers;
    }
    if (resp.content && LEAK.test(JSON.stringify(resp.content))) delete resp.content;
  }
  // summary legible: "Recurso · Acción · versión" (Postman solo trae "List", "Edit", etc.)
  const label = V.versionLabel(o.info);
  if (!op['x-sima-summary']) op['x-sima-summary'] = (op.summary || '').replace(SUFFIX_RE, '');
  const action = V.MAP.actionLabels[op['x-sima-summary'].trim().toLowerCase()] || op['x-sima-summary'];
  const resLabel = V.MAP.resourceLabels[o.info.resource];
  if (!resLabel) missingLabels.add(o.info.resource);
  const resName = resLabel || o.info.resource.replace(/_/g, ' ');
  op.summary = `${resName} · ${action} · ${label}`;
  // nota de versión al inicio de la descripción
  const desc = (op.description || '').replace(NOTE_RE, '');
  op.description = `**Versión:** ${label} · ${STATUS_TEXT[o.status]}\n\n${desc}`.trimEnd();
  // tag + deprecated
  op.tags = [o.status === 'deprecated' ? V.MAP.legacyGroup : o.domain.name];
  if (o.status === 'deprecated') op.deprecated = true;
  else delete op.deprecated;
  op['x-sima-version'] = o.info.version;
  op['x-sima-integration'] = o.info.integration;
  op['x-sima-status'] = o.status;
  op['x-sima-domain'] = o.domain.name;
  op['x-sima-slug'] = o.domain.slug;
  // parámetro {id} para paths que tenían un ID numérico
  if (o.path.includes('{id}') && !(op.parameters || []).some((p) => p.in === 'path' && p.name === 'id')) {
    op.parameters = [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'ID del recurso' }, ...(op.parameters || [])];
  }
}

/* ---------- reconstruir paths ordenados ---------- */
const methodOrder = (m) => V.METHODS.indexOf(m);
ops.sort((a, b) =>
  (a.status === 'deprecated') - (b.status === 'deprecated') ||
  a.domain.order - b.domain.order ||
  b.info.version - a.info.version ||
  a.path.localeCompare(b.path) ||
  methodOrder(a.method) - methodOrder(b.method)
);

const newPaths = {};
for (const o of ops) {
  newPaths[o.path] = newPaths[o.path] || {};
  if (newPaths[o.path][o.method]) {
    console.error(`✖ Colisión luego de normalizar: ${o.method.toUpperCase()} ${o.path} (${o.rawPath})`);
    process.exit(1);
  }
  newPaths[o.path][o.method] = o.op;
}
spec.paths = newPaths;

const used = new Set(ops.map((o) => o.op.tags[0]));
spec.tags = [
  ...V.MAP.domains.filter((d) => used.has(d.name)).map((d) => ({ name: d.name })),
  ...(used.has(V.MAP.legacyGroup) ? [{ name: V.MAP.legacyGroup, description: 'Endpoints v1/v2 que ya tienen reemplazo. No los uses en integraciones nuevas.' }] : []),
];

if (missingLabels.size) console.warn('⚠ Recursos sin etiqueta en resourceLabels (se usa el nombre técnico): ' + [...missingLabels].join(', '));
fs.writeFileSync(specPath, YAML.stringify(spec, { lineWidth: 0 }));
console.log(`openapi.yaml patched successfully (${ops.length} operaciones, ${excluded.length} excluidas)`);
excluded.forEach((e) => console.log('  excluida: ' + e));
