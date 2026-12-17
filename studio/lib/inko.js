'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const API = 'https://api.inkotype.com/v1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const styleCache = new Map();

function getKey() {
  const file = path.join(ROOT, '.inko', 'key');
  if (!fs.existsSync(file)) {
    const error = new Error('尚未配置 Inko API key');
    error.code = 'INKO_KEY_MISSING';
    throw error;
  }
  const key = fs.readFileSync(file, 'utf8').trim();
  if (!key) {
    const error = new Error('Inko API key 文件为空');
    error.code = 'INKO_KEY_MISSING';
    throw error;
  }
  return key;
}

function clearCache() {
  styleCache.clear();
}

async function api(method, endpoint, body, { idempotencyKey, timeoutMs = 45000, tries = 12 } = {}) {
  const key = getKey();
  let lastError;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const headers = {
        Authorization: `Bearer ${key}`,
        Connection: 'close',
      };
      if (body != null) headers['Content-Type'] = 'application/json';
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
      let response;
      try {
        response = await fetch(API + endpoint, {
          method,
          headers,
          body: body != null ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      const text = await response.text();
      if (response.ok) return text ? JSON.parse(text) : null;
      lastError = new Error(`Inko API HTTP ${response.status}: ${text.slice(0, 500)}`);
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        lastError.status = response.status;
        throw lastError;
      }
    } catch (error) {
      lastError = error;
      if (error.status && error.status >= 400 && error.status < 500 && error.status !== 429) {
        throw error;
      }
    }
    await sleep(Math.min(1000 * (attempt + 1), 8000));
  }
  throw lastError || new Error('Inko API 请求失败');
}

async function getAccount() {
  return api('GET', '/account');
}

function previewFor(style, model) {
  const previews = style.preview || {};
  const selected = previews[model] || previews['logic-1'] || previews['lyric-1'] || previews.inko1;
  if (!selected || typeof selected !== 'object') return null;
  return { card: selected.card || null, page: selected.page || null };
}

function normalizeStyle(style, model) {
  return {
    id: String(style.id),
    label: style.label || `No.${style.id}`,
    kind: style.kind || 'preset',
    models: Array.isArray(style.models) ? style.models : [],
    favorite: Boolean(style.favorite),
    default: Boolean(style.default),
    facets: style.facets || {},
    preview: previewFor(style, model),
  };
}

async function getStyles(model = 'logic-1') {
  if (!['logic-1', 'lyric-1'].includes(model)) {
    throw new Error('未知的 Inko 模型');
  }
  if (styleCache.has(model)) return styleCache.get(model);
  const response = await api('GET', `/styles?model=${encodeURIComponent(model)}`, null, { timeoutMs: 60000 });
  const data = Array.isArray(response?.data) ? response.data : [];
  styleCache.set(model, data);
  return data;
}

async function listStyles(model = 'logic-1', { query = '', limit = 36 } = {}) {
  const all = await getStyles(model);
  const q = String(query || '').trim().toLowerCase();
  let rows = all.filter((style) => {
    const models = Array.isArray(style.models) ? style.models : [];
    if (!models.includes(model)) return false;
    if (!q) return true;
    const id = String(style.id || '').toLowerCase();
    const label = String(style.label || '').toLowerCase();
    return id.includes(q) || label.includes(q);
  });

  const score = (style) => {
    const f = style.facets || {};
    return [
      style.default ? 0 : 1,
      style.favorite ? 0 : 1,
      style.kind === 'custom' ? 0 : 1,
      -(Number(f.neat) || 0),
      -(Number(f.beauty) || 0),
    ];
  };
  const compare = (a, b) => {
    if (q) {
      const aExact = String(a.id).toLowerCase() === q ? 0 : 1;
      const bExact = String(b.id).toLowerCase() === q ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    }
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i += 1) {
      if (sa[i] !== sb[i]) return sa[i] - sb[i];
    }
    return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
  };
  rows.sort(compare);
  return {
    total: rows.length,
    styles: rows.slice(0, Math.max(1, Math.min(Number(limit) || 36, 120))).map((style) => normalizeStyle(style, model)),
  };
}

async function findStyle(id, model = 'logic-1') {
  const all = await getStyles(model);
  const style = all.find((item) => String(item.id) === String(id));
  if (!style) return null;
  if (!Array.isArray(style.models) || !style.models.includes(model)) return null;
  return normalizeStyle(style, model);
}

async function layout(layoutSpec, model = 'logic-1') {
  return api('POST', '/layout', { model, layout: layoutSpec }, { timeoutMs: 60000 });
}

async function quote(text, model = 'logic-1') {
  return api('POST', '/quote', { text, model }, { timeoutMs: 60000 });
}

async function submitJob(layoutSpec, model = 'logic-1', idempotencyKey, style = null) {
  const body = {
    model,
    label: 'visible',
    layout: layoutSpec,
  };
  if (style) body.style = style;
  return api('POST', '/generations', body, {
    idempotencyKey: idempotencyKey || undefined,
    timeoutMs: 60000,
  });
}

async function waitForJob(jobId, onUpdate) {
  const deadline = Date.now() + 3 * 60 * 60 * 1000;
  let lastStatus = '';
  for (;;) {
    const job = await api('GET', `/generations/${encodeURIComponent(jobId)}`, null, { timeoutMs: 30000 });
    const status = `${job.status}${job.queue_position ? ` (queue ${job.queue_position})` : ''}`;
    if (status !== lastStatus) {
      lastStatus = status;
      if (onUpdate) onUpdate(job);
    }
    if (job.status === 'succeeded') return job;
    if (job.status === 'failed' || job.status === 'canceled') {
      throw new Error(`Inko 任务${job.status === 'failed' ? '失败' : '已取消'}${job.error ? `: ${JSON.stringify(job.error).slice(0, 500)}` : ''}`);
    }
    if (Date.now() > deadline) throw new Error('等待 Inko 任务超时');
    await sleep(8000);
  }
}

async function fetchBuffer(url, tries = 8) {
  let lastError;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      lastError = new Error(`下载失败 HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(Math.min(1000 * (attempt + 1), 5000));
  }
  throw lastError || new Error('下载失败');
}

async function downloadJobPages(job, outDir) {
  const fsp = fs.promises;
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.writeFile(path.join(outDir, 'job.json'), JSON.stringify(job, null, 2), 'utf8');
  const pages = [...(job.files?.pages || [])].sort((a, b) => Number(a.index) - Number(b.index));
  const saved = [];
  for (const page of pages) {
    const url = page.png || page.webp;
    if (!url) continue;
    const buffer = await fetchBuffer(url);
    const name = `page-${Number(page.index) + 1}.png`;
    await fsp.writeFile(path.join(outDir, name), buffer);
    saved.push(name);
  }
  return saved;
}

module.exports = {
  getKey,
  clearCache,
  api,
  getAccount,
  listStyles,
  getStyles,
  findStyle,
  layout,
  quote,
  submitJob,
  waitForJob,
  downloadJobPages,
  sleep,
};
