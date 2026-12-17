'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { URL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const chaoxing = require('./lib/chaoxing');
const inko = require('./lib/inko');
const deepseek = require('./lib/deepseek');
const settings = require('./lib/settings');
const report = require('./lib/report');

const HOST = '127.0.0.1';
const PORT = Number(process.env.STUDIO_PORT || 8787);
const MAX_BODY = 80 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, status, error) {
  const code = error && error.code ? String(error.code) : 'ERROR';
  const message = error && error.message ? error.message : String(error || '未知错误');
  sendJson(res, status, { error: { code, message } });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '');
    if (!contentType.toLowerCase().includes('application/json')) {
      const error = new Error('请求需要 application/json');
      error.statusCode = 415;
      reject(error);
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        const error = new Error('上传内容过大');
        error.statusCode = 413;
        req.destroy();
        reject(error);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        const error = new Error('JSON 格式不正确');
        error.statusCode = 400;
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function sourceLabel(source) {
  if (source === 'dsh') return '当前 DSH 默认凭证';
  if (source === 'file') return '本地 DeepSeek key';
  if (source === 'env') return '环境变量 DEEPSEEK_API_KEY';
  return source || '';
}

async function cookieStatus() {
  try {
    chaoxing.getCookieFile();
    const session = await chaoxing.validate();
    if (session.state === 'expired') {
      return {
        configured: true,
        valid: false,
        name: session.name || '',
        message: '学习通登录已过期，请重新粘贴 Cookie',
      };
    }
    return {
      configured: true,
      valid: session.state === 'ok',
      name: session.name || '',
      message: session.state === 'ok' ? '' : `暂时无法验证：${session.message || '网络错误'}`,
    };
  } catch (error) {
    return {
      configured: false,
      valid: false,
      name: '',
      message: error.code === 'COOKIE_MISSING' ? '尚未配置学习通 Cookie' : error.message,
    };
  }
}

async function inkoStatus() {
  try {
    const account = await inko.getAccount();
    return {
      configured: true,
      valid: true,
      customSeats: Number(account.custom_seats || 0),
      canRemoveLabel: Boolean(account.can_remove_label),
      message: '',
    };
  } catch (error) {
    const missing = error.code === 'INKO_KEY_MISSING';
    return {
      configured: !missing,
      valid: false,
      customSeats: 0,
      canRemoveLabel: false,
      message: missing ? '尚未配置 Inko API key' : error.message,
    };
  }
}

async function deepseekStatus() {
  try {
    const info = await deepseek.detectModel();
    return {
      configured: true,
      valid: Boolean(info.hasVision),
      model: info.model,
      hasVision: Boolean(info.hasVision),
      source: info.source,
      sourceLabel: sourceLabel(info.source),
      message: info.hasVision ? '' : '当前凭证没有可用的视觉模型',
    };
  } catch (error) {
    return {
      configured: error.code !== 'DEEPSEEK_KEY_MISSING',
      valid: false,
      model: '',
      hasVision: false,
      source: '',
      sourceLabel: '',
      message: error.code === 'DEEPSEEK_KEY_MISSING' ? '尚未配置 DeepSeek API key' : error.message,
    };
  }
}

async function getState() {
  const [cookie, inkoState, deepseekState] = await Promise.all([
    cookieStatus(),
    inkoStatus(),
    deepseekStatus(),
  ]);
  const font = settings.readSettings().font;
  return {
    chaoxing: cookie,
    inko: inkoState,
    deepseek: deepseekState,
    font,
    setupComplete: Boolean(
      cookie.configured &&
        cookie.valid !== false &&
        inkoState.configured &&
        inkoState.valid &&
        deepseekState.configured &&
        deepseekState.valid
    ),
    example: {
      safeArea: '已校准：海南大学学生实验记录纸',
      background: 'report/work/page1_background.png',
    },
  };
}

async function testInkoKey(key) {
  const cleaned = String(key || '').trim();
  if (!cleaned) throw new Error('请填写 Inko API key');
  const response = await fetch('https://api.inkotype.com/v1/account', {
    headers: {
      Authorization: `Bearer ${cleaned}`,
      Connection: 'close',
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Inko API key 验证失败：HTTP ${response.status}`);
  return text ? JSON.parse(text) : null;
}

async function saveInkoKey(key) {
  const cleaned = String(key || '').trim();
  await testInkoKey(cleaned);
  const dir = path.join(ROOT, '.inko');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'key'), cleaned, { encoding: 'utf8', mode: 0o600 });
  inko.clearCache();
}

function deleteDeepseekOverride() {
  const file = path.join(ROOT, '.studio', 'deepseek.key');
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* ignore */
  }
  deepseek.clearCache();
}

async function saveDeepseekKey(key) {
  const cleaned = String(key || '').trim();
  if (!cleaned) {
    deleteDeepseekOverride();
    return;
  }
  const info = await deepseek.detectModel(cleaned);
  if (!info.hasVision) throw new Error('这个 DeepSeek key 没有可用的视觉模型');
  const dir = path.join(ROOT, '.studio');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'deepseek.key'), cleaned, { encoding: 'utf8', mode: 0o600 });
  deepseek.clearCache();
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/state') {
    sendJson(res, 200, await getState());
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/chaoxing/cookie') {
    const body = await readJson(req);
    await chaoxing.saveCookie(body.cookie);
    sendJson(res, 200, await getState());
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/inko/key') {
    const body = await readJson(req);
    await saveInkoKey(body.key);
    sendJson(res, 200, await getState());
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/deepseek/key') {
    const body = await readJson(req);
    await saveDeepseekKey(body.key);
    sendJson(res, 200, await getState());
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/fonts') {
    const model = url.searchParams.get('model') === 'lyric-1' ? 'lyric-1' : 'logic-1';
    const query = url.searchParams.get('q') || '';
    const limit = Number(url.searchParams.get('limit') || 36);
    if (url.searchParams.get('refresh')) inko.clearCache();
    const result = await inko.listStyles(model, { query, limit });
    const current = settings.readSettings().font;
    if (!query && current.model === model && !result.styles.some((style) => style.id === current.id)) {
      result.styles.unshift({
        ...current,
        models: [model],
        favorite: false,
        default: false,
        facets: {},
        preview: null,
      });
      result.styles = result.styles.slice(0, Math.max(1, limit));
    }
    sendJson(res, 200, { model, total: result.total, styles: result.styles, current });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/settings/font') {
    const body = await readJson(req);
    const model = body.model === 'lyric-1' ? 'lyric-1' : 'logic-1';
    if (!body.id) throw new Error('缺少字迹编号');
    const style = await inko.findStyle(body.id, model);
    if (!style) throw new Error('找不到这个字迹，或它不支持当前模型');
    const saved = settings.saveFont({ id: style.id, label: style.label, model, kind: style.kind });
    sendJson(res, 200, { font: saved.font });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/chaoxing/inspect') {
    const body = await readJson(req);
    const result = await chaoxing.inspectLinks(body.urls);
    sendJson(res, 200, { results: result.results });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/chaoxing/download') {
    const body = await readJson(req);
    const result = await chaoxing.downloadSelected({ urls: body.urls, objectids: body.objectids });
    sendJson(res, 200, result);
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/files') {
    sendJson(res, 200, { files: chaoxing.listSourceFiles() });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/template/image') {
    const file = path.join(ROOT, 'report', 'work', 'page1_background.png');
    if (!fs.existsSync(file)) {
      sendJson(res, 404, { error: { code: 'TEMPLATE_MISSING', message: '记录纸底图不存在' } });
      return true;
    }
    const data = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'Content-Length': data.length });
    res.end(data);
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/report/start') {
    const body = await readJson(req);
    const started = report.startReport({ source: body.source, dataImages: body.dataImages });
    sendJson(res, 200, started);
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/report/status') {
    const id = url.searchParams.get('id');
    const job = id ? report.getJob(id) : null;
    if (!job) {
      sendJson(res, 404, { error: { code: 'JOB_NOT_FOUND', message: '找不到这个生成任务' } });
      return true;
    }
    sendJson(res, 200, { job });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/report/file') {
    const id = url.searchParams.get('id');
    const name = url.searchParams.get('name');
    const job = id ? report.getJobInternal(id) : null;
    if (!job) {
      sendJson(res, 404, { error: { code: 'JOB_NOT_FOUND', message: '找不到这个生成任务' } });
      return true;
    }
    let file = null;
    let contentType = 'application/octet-stream';
    let disposition = 'inline';
    if (name === 'report.pdf' && job.reportFile) {
      file = job.reportFile;
      contentType = 'application/pdf';
      disposition = 'inline; filename="report.pdf"';
    } else if (name === 'report_text.txt') {
      file = path.join(job.dir, 'report_text.txt');
      contentType = 'text/plain; charset=utf-8';
    } else if (/^page-\d+\.png$/.test(name || '')) {
      file = path.join(job.dir, 'out', name);
      contentType = 'image/png';
    }
    if (!file || !fs.existsSync(file)) {
      sendJson(res, 404, { error: { code: 'FILE_NOT_FOUND', message: '文件尚未生成或不存在' } });
      return true;
    }
    const data = fs.readFileSync(file);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Disposition': disposition,
      'Cache-Control': 'no-store',
      'Content-Length': data.length,
    });
    res.end(data);
    return true;
  }
  return false;
}

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const relative = pathname.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, relative);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const data = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Content-Length': data.length,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(data);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    if (url.pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, url);
      if (!handled) {
        sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } });
      }
      return;
    }
    serveStatic(req, res, url);
  } catch (error) {
    if (!res.headersSent) {
      sendError(res, error.statusCode || 400, error);
    } else {
      res.end();
    }
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Set STUDIO_PORT to another port.`);
  } else {
    console.error(error.stack || error.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Studio ready at http://${HOST}:${PORT}`);
  if (process.argv.includes('--open') || process.env.STUDIO_OPEN === '1') {
    const url = `http://${HOST}:${PORT}`;
    try {
      if (process.platform === 'win32') {
        execFile('cmd', ['/c', 'start', '', url], { windowsHide: true });
      } else if (process.platform === 'darwin') {
        execFile('open', [url]);
      } else {
        execFile('xdg-open', [url]);
      }
    } catch {
      /* opening a browser is best-effort */
    }
  }
});
