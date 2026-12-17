'use strict';

/**
 * 学习通下载工具共用的小型工具库。
 * 仅依赖 Node.js 内置模块，便于把整个目录复制到别的机器使用。
 */

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isChaoxingHost(host) {
  host = String(host || '').toLowerCase();
  return host === 'chaoxing.com' || host.endsWith('.chaoxing.com');
}

/* ------------------------------------------------------------------ */
/* Cookie handling                                                     */
/* ------------------------------------------------------------------ */

function normalizeCookie(raw, defaults = {}) {
  if (!raw || typeof raw !== 'object' || !raw.name) return null;
  return {
    name: String(raw.name),
    value: raw.value == null ? '' : String(raw.value),
    domain: raw.domain ? String(raw.domain) : defaults.domain || '.chaoxing.com',
    path: raw.path ? String(raw.path) : defaults.path || '/',
    secure: raw.secure !== false,
    httpOnly: Boolean(raw.httpOnly),
    expires: raw.expires,
    sameSite: raw.sameSite,
  };
}

function parseCookieString(value) {
  const cookies = [];
  for (const line of String(value || '').split(/[;\r\n]+/)) {
    const text = line.trim();
    if (!text) continue;
    const index = text.indexOf('=');
    if (index <= 0) continue;
    cookies.push(
      normalizeCookie({
        name: text.slice(0, index).trim(),
        value: text.slice(index + 1).trim(),
      })
    );
  }
  return cookies.filter(Boolean);
}

function cookiesFromJson(data) {
  if (Array.isArray(data)) return data.map((item) => normalizeCookie(item)).filter(Boolean);
  if (data && Array.isArray(data.cookies)) {
    return data.cookies.map((item) => normalizeCookie(item)).filter(Boolean);
  }
  if (data && typeof data === 'object') {
    // { "_uid": "...", "_d": "..." } 这种简单映射
    const result = [];
    for (const [name, value] of Object.entries(data)) {
      if (typeof value === 'string') {
        result.push(normalizeCookie({ name, value }));
      }
    }
    return result;
  }
  return [];
}

function parseCookieFileText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  if (/^\s*curl(?:\.exe)?\b/im.test(trimmed)) {
    const cookies = parseCurlCookies(trimmed);
    if (!cookies.length) {
      throw new Error('cURL 文本里没有找到 Cookie 请求头。请复制包含 Cookie 的学习通网络请求。');
    }
    return cookies;
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return cookiesFromJson(JSON.parse(trimmed));
  }
  return parseCookieString(trimmed);
}

/**
 * 支持直接从 Chrome DevTools 的「Copy as cURL (bash / cmd)」中提取 Cookie。
 * 只需要复制整段 curl 文本保存到文件即可。
 */
function parseCurlCookies(text) {
  const cookieStrings = [];
  const collect = (matches, isCookieOption) => {
    for (const match of matches) {
      let value = match[1];
      if (value.includes('^')) value = value.replace(/\^/g, '');
      if (isCookieOption) {
        cookieStrings.push(value.trim());
        continue;
      }
      const header = /^\s*cookie\s*:\s*([\s\S]*)$/i.exec(value);
      if (header) cookieStrings.push(header[1].trim());
    }
  };

  const headerSingle = [];
  const headerDouble = [];
  for (const match of text.matchAll(/(?:^|\s)(?:-H|--header)\s+'([^']*)'/g)) headerSingle.push(match);
  for (const match of text.matchAll(/(?:^|\s)(?:-H|--header)\s+"([^"]*)"/g)) headerDouble.push(match);
  collect(headerSingle, false);
  collect(headerDouble, false);

  const cookieOptionSingle = [];
  const cookieOptionDouble = [];
  for (const match of text.matchAll(/(?:^|\s)(?:-b|--cookie)\s+'([^']*)'/g)) cookieOptionSingle.push(match);
  for (const match of text.matchAll(/(?:^|\s)(?:-b|--cookie)\s+"([^"]*)"/g)) cookieOptionDouble.push(match);
  collect(cookieOptionSingle, true);
  collect(cookieOptionDouble, true);

  return parseCookieString(cookieStrings.join('; '));
}

class CookieJar {
  constructor(cookies) {
    this.cookies = (cookies || []).map((item) => normalizeCookie(item)).filter(Boolean);
  }

  static fromString(value) {
    return new CookieJar(parseCookieString(value));
  }

  static fromFile(file) {
    const text = fs.readFileSync(file, 'utf8');
    return new CookieJar(parseCookieFileText(text));
  }

  static fromJson(data) {
    return new CookieJar(cookiesFromJson(data));
  }

  /**
   * 返回发往 url 的 Cookie 请求头。只发送域名和路径匹配的 Cookie，
   * 这样重定向到 CDN 或第三方域名时不会泄漏学习通话权。
   */
  headerFor(url) {
    const target = url instanceof URL ? url : new URL(url);
    const host = target.hostname.toLowerCase();
    const reqPath = target.pathname || '/';

    const matches = this.cookies.filter((cookie) => {
      let domain = cookie.domain.toLowerCase();
      if (!domain) return false;
      const hostOnly = !domain.startsWith('.');
      if (domain.startsWith('.')) domain = domain.slice(1);
      const hostOk = hostOnly ? host === domain : host === domain || host.endsWith('.' + domain);
      if (!hostOk) return false;

      const cookiePath = cookie.path || '/';
      const pathOk =
        cookiePath === '/' ||
        reqPath === cookiePath ||
        reqPath.startsWith(cookiePath.endsWith('/') ? cookiePath : cookiePath + '/');
      if (!pathOk) return false;

      if (cookie.expires && Number(cookie.expires) > 0) {
        const expiresMs = Number(cookie.expires) > 1e12 ? Number(cookie.expires) : Number(cookie.expires) * 1000;
        if (expiresMs < Date.now()) return false;
      }
      return true;
    });

    // 更具体的 Cookie 放前面；同名 Cookie 只保留最具体的一个。
    matches.sort((a, b) => {
      const domainDiff = (b.domain || '').length - (a.domain || '').length;
      if (domainDiff !== 0) return domainDiff;
      return (b.path || '').length - (a.path || '').length;
    });

    const seen = new Set();
    const parts = [];
    for (const cookie of matches) {
      if (seen.has(cookie.name)) continue;
      seen.add(cookie.name);
      parts.push(`${cookie.name}=${cookie.value}`);
    }
    return parts.join('; ');
  }

  get(name) {
    const cookie = this.cookies.find((item) => item.name === name);
    return cookie ? cookie.value : null;
  }

  toPlaywrightJson() {
    return {
      cookies: this.cookies.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: typeof cookie.expires === 'number' ? cookie.expires : -1,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite || 'Lax',
      })),
    };
  }
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function headersFor(url, jar, extra = {}) {
  const headers = {
    'User-Agent': USER_AGENT,
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...extra,
  };
  if (jar) {
    const cookie = jar.headerFor(url);
    if (cookie) headers.Cookie = cookie;
  }
  return headers;
}

/**
 * 跟随重定向的 fetch。重定向到非学习通域名时会自动去掉 Cookie。
 * 不使用 fetch 自带的 redirect: 'follow'，避免跨域重定向时携带 Cookie。
 */
async function request(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = undefined,
    jar = null,
    timeout = 30000,
    maxRedirects = 10,
  } = options;

  let current = new URL(url);
  let currentMethod = method;
  let currentBody = body;

  for (let redirects = 0; ; redirects += 1) {
    let response;
    try {
      response = await fetch(current, {
        method: currentMethod,
        headers: headersFor(current, jar, headers),
        body: currentBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      const wrapped = new Error(`请求失败 ${current.hostname}: ${error.message}`);
      wrapped.cause = error;
      throw wrapped;
    }

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      if (redirects >= maxRedirects) throw new Error(`重定向次数过多: ${current}`);
      const next = new URL(location, current);
      await response.arrayBuffer().catch(() => {});
      if (next.hostname.toLowerCase().startsWith('passport')) {
        const error = new Error('NEED_LOGIN');
        error.code = 'NEED_LOGIN';
        throw error;
      }
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
      ) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      current = next;
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      const contentType = response.headers.get('content-type') || '';
      if (/text\/html/i.test(contentType) || response.status === 401) {
        // 不能只凭状态码判断，交给调用方决定；标记一下方便排查。
      }
    }
    return response;
  }
}

async function requestJson(url, options = {}) {
  const response = await request(url, {
    ...options,
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', ...(options.headers || {}) },
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`接口返回了非 JSON 内容 (${response.status}): ${text.slice(0, 200)}`);
  }
  if (!response.ok) {
    throw new Error(`接口 HTTP ${response.status}: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return data;
}

/* ------------------------------------------------------------------ */
/* Chrome / DevTools Protocol                                          */
/* ------------------------------------------------------------------ */

function findChrome(chromePath) {
  if (chromePath) {
    if (!fs.existsSync(chromePath)) throw new Error(`找不到 Chrome: ${chromePath}`);
    return chromePath;
  }
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;

  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.PROGRAMFILES || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env.PROGRAMFILES || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
          ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  throw new Error('找不到 Chrome/Edge，请用 --chrome 指定可执行文件路径。');
}

function normalizeCdpEndpoint(value) {
  let text = String(value || '').trim();
  if (/^\d+$/.test(text)) return `http://127.0.0.1:${text}`;
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  return text.replace(/\/+$/, '');
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
  }

  async connect() {
    if (typeof WebSocket !== 'function') {
      throw new Error(`当前 Node.js (${process.version}) 没有内置 WebSocket，请使用 Node.js 22 或更新版本。`);
    }
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 CDP 超时')), 15000);
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('连接 CDP 失败'));
      });
    });
    this.ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject, timer } = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(timer);
        if (message.error) reject(new Error(`${message.error.message || 'CDP error'} (${JSON.stringify(message.error)})`));
        else resolve(message.result);
      } else if (message.method) {
        for (const listener of this.listeners) {
          try {
            listener(message);
          } catch {
            /* ignore listener errors */
          }
        }
      }
    });
    this.ws.addEventListener('close', () => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error('CDP 连接已关闭'));
      }
      this.pending.clear();
    });
  }

  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (!this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error('CDP 尚未连接'));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      if (this.ws) this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function getCdpJson(base, endpoint, method = 'GET') {
  const response = await fetch(`${base}${endpoint}`, { method });
  if (!response.ok) throw new Error(`CDP HTTP ${response.status}: ${endpoint}`);
  return response.json();
}

async function waitForCdp(base, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await getCdpJson(base, '/json/version');
    } catch (error) {
      lastError = error;
      await sleep(250);
    }
  }
  throw new Error(`等待 Chrome 开发者工具端口超时: ${lastError ? lastError.message : base}`);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * 启动一个独立的 Chrome 实例（默认无界面）。会使用独立的 user-data-dir，
 * 不会读取或修改日常浏览器的配置。
 */
function launchChrome(options = {}) {
  const {
    chromePath = findChrome(options.chrome),
    profileDir,
    headless = true,
    port = 9222,
    extraArgs = [],
    windowSize = '1280,960',
  } = options;

  if (!profileDir) throw new Error('launchChrome 需要 profileDir');
  fs.mkdirSync(profileDir, { recursive: true });

  const args = [
    ...(headless ? ['--headless=new', '--disable-gpu'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-features=Translate,MediaRouter',
    '--remote-allow-origins=*',
    `--window-size=${windowSize}`,
    '--lang=zh-CN',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    ...extraArgs,
    'about:blank',
  ];

  const child = spawn(chromePath, args, {
    stdio: 'ignore',
    windowsHide: headless,
    detached: false,
  });
  child.on('error', () => {});
  return child;
}

async function openTarget(base, url) {
  try {
    return await getCdpJson(base, `/json/new?${encodeURIComponent(url)}`, 'PUT');
  } catch {
    return await getCdpJson(base, `/json/new?${encodeURIComponent(url)}`, 'GET');
  }
}

/* ------------------------------------------------------------------ */
/* Misc helpers                                                        */
/* ------------------------------------------------------------------ */

function parseChromeCookieList(base, cookies) {
  return (cookies || []).filter((cookie) => isChaoxingHost(String(cookie.domain || '').replace(/^\./, '')));
}

function decodeBase64DataUrl(dataUrl) {
  const marker = ';base64,';
  const index = dataUrl.indexOf(marker);
  if (index < 0) throw new Error('不是 base64 data URL');
  return Buffer.from(dataUrl.slice(index + marker.length), 'base64');
}

module.exports = {
  USER_AGENT,
  sleep,
  isChaoxingHost,
  CookieJar,
  parseCookieFileText,
  parseCurlCookies,
  cookiesFromJson,
  request,
  requestJson,
  findChrome,
  normalizeCdpEndpoint,
  CDP,
  getCdpJson,
  waitForCdp,
  getFreePort,
  launchChrome,
  openTarget,
  decodeBase64DataUrl,
};
