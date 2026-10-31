'use strict';
/**
 * Clasificación de operaciones por dominio / versión.
 * Todo sale del PATH (las carpetas de Postman dicen "Version 1" aunque la URL sea /api/v2/...).
 */
const path = require('path');
const MAP = require(path.join(__dirname, '..', 'version-map.json'));

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const PREFIX = /^\/(?:app_dev\.php\/)?(?:integration\/)?api\/v(\d+)\/(?:third_party\/)?/;

const resourceToDomain = new Map();
MAP.domains.forEach((d, i) => d.resources.forEach((r) => resourceToDomain.set(r, { ...d, order: i })));

/** Saca /app_dev.php y reemplaza IDs numéricos por {id}. */
function normalizePath(p) {
  return p
    .replace(/^\/app_dev\.php/, '')
    .split('/')
    .map((seg) => (/^\d+$/.test(seg) ? '{id}' : seg))
    .join('/');
}

function parsePath(p) {
  const m = p.match(PREFIX);
  if (!m) return null;
  const rest = p.slice(m[0].length).split('/').filter(Boolean);
  return {
    version: Number(m[1]),
    integration: p.includes('/integration/'),
    resource: rest[0],
    rest,
  };
}

/** Clave para encontrar la "hermana" de otra versión: método + recurso (con alias) + forma del path. */
function equivalenceKey(method, parsed) {
  const res = MAP.resourceAlias[parsed.resource] || parsed.resource;
  const shape = parsed.rest.slice(1).map((s) => (/^\{.*\}$/.test(s) || /^\d+$/.test(s) ? '{}' : s));
  return [method, res, ...shape].join(' ');
}

function versionLabel(info) {
  if (info.integration) return `v${info.version} integración`;
  return `v${info.version}`;
}

module.exports = { MAP, METHODS, PREFIX, resourceToDomain, normalizePath, parsePath, equivalenceKey, versionLabel };
