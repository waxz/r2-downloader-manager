// Shared helpers for the REST API and the MCP server: constant-time key
// comparison, storage path normalization, and admin-configurable settings.

// SHA-256 hex digest
async function sha256(input) {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// 常量时间字符串比较：先对两个值做定长的 SHA-256 摘要，再逐字节异或累加比较，
// 不做提前返回。用于比较凭据（API Key），避免像
// `a === b` 这种一旦发现不同字符就立刻短路返回的比较方式，被用来通过响应
// 时间差逐字符猜测出正确的密钥。
export async function timingSafeEqual(a, b) {
  const [hashA, hashB] = await Promise.all([sha256(String(a ?? '')), sha256(String(b ?? ''))]);
  let diff = hashA.length ^ hashB.length;
  const len = Math.max(hashA.length, hashB.length);
  for (let i = 0; i < len; i++) {
    diff |= (hashA.charCodeAt(i) || 0) ^ (hashB.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// ============================================================================
// SYSTEM SETTINGS
// ============================================================================
// Persisted as one JSON object in the same bucket, editable from the Admin
// panel without a redeploy. No leading "/": user-facing keys all have one, so
// this stays in the hidden namespace (.tokens/, .settings/, ...).
const SETTINGS_KEY = ".settings/system.json";

export const DEFAULT_SETTINGS = {
  siteTitle: "R2 Drive",
  defaultShareHours: 24,
  allowPublicShares: true,
  maintenanceMode: false,
};

export async function getSettings(env) {
  try {
    const obj = await env.WEBDAV_STORAGE.get(SETTINGS_KEY);
    if (!obj) return { ...DEFAULT_SETTINGS };
    const stored = await obj.json();
    // Only known fields, so keys saved by older versions are dropped.
    const out = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (stored[key] !== undefined) out[key] = stored[key];
    }
    return out;
  } catch (error) {
    console.error("Failed to read system settings, using defaults:", error);
    return { ...DEFAULT_SETTINGS };
  }
}

// Accepts only known fields, with basic type/range checks.
export function sanitizeSettingsPatch(body) {
  const out = {};
  if (!body || typeof body !== "object") return out;
  if (typeof body.siteTitle === "string" && body.siteTitle.trim()) {
    out.siteTitle = body.siteTitle.trim().slice(0, 60);
  }
  if (Number.isFinite(body.defaultShareHours)) {
    out.defaultShareHours = Math.min(Math.max(1, body.defaultShareHours), 999);
  }
  for (const key of ["allowPublicShares", "maintenanceMode"]) {
    if (typeof body[key] === "boolean") out[key] = body[key];
  }
  return out;
}

export async function saveSettings(env, patch) {
  const current = await getSettings(env);
  const next = { ...current, ...sanitizeSettingsPatch(patch) };
  await env.WEBDAV_STORAGE.put(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

// ============================================================================
// PATHS
// ============================================================================
// Every user-facing key has a leading "/" and, except for the root, no
// trailing one.
export function normalizeStoragePath(path) {
  if (!path) return "/";
  let normalized = path.startsWith("/") ? path : "/" + path;
  normalized = normalized.replace(/\/+/g, "/");
  if (normalized !== "/" && normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export function joinStoragePath(base, path) {
  if (!base) return `/${path}`;
  if (!path) return base;
  const baseClean = base.endsWith("/") ? base.slice(0, -1) : base;
  const pathClean = path.startsWith("/") ? path.slice(1) : path;
  return `${baseClean}/${pathClean}`.replace(/\/+/g, "/");
}
