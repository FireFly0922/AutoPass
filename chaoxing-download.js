#!/usr/bin/env node
'use strict';

/**
 * 学习通（超星）章节文档下载器
 *
 * 用法：
 *   node chaoxing-download.js --cookie-file .chaoxing/cookies.json <章节链接1> [章节链接2 ...]
 *   node chaoxing-download.js --cdp 9222 <章节链接>
 *
 * 默认把章节里的 PPT / PPTX / PDF 附件保存到 ./example。
 * 只使用 Node.js 内置模块，不需要安装依赖。
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');

const lib = require('./lib');
const {
  CookieJar,
  request,
  requestJson,
  isChaoxingHost,
  normalizeCdpEndpoint,
  waitForCdp,
  getCdpJson,
  openTarget,
  CDP,
  sleep,
} = lib;

const MOOC_BASE = 'https://mooc1.chaoxing.com';
const CARD_API_VERSION = '2025-0424-1038-3';
const MAX_CARD_PAGES = 9;
const DEFAULT_TYPES = ['ppt', 'pptx', 'pdf'];
const ALL_DOC_TYPES = ['ppt', 'pptx', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'rtf', 'wps'];
const KNOWN_EXTENSIONS = new Set([
  ...ALL_DOC_TYPES,
  'zip', 'rar', '7z', 'mp4', 'mp3', 'wav', 'avi', 'mov', 'wmv', 'flv',
  'jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'html', 'htm', 'csv', 'epub', 'mobi',
]);
const CATEGORY_TYPES = new Set([
  'video', 'audio', 'image', 'document', 'workid', 'live', 'read', 'insertdoc',
  'link', 'url', 'attachment', 'file', 'office', 'pdf', 'ppt', 'pptx',
]);

const HELP = `
学习通章节文档下载器

用法:
  node chaoxing-download.js [选项] <学习通章节链接> [更多链接...]

常用选项:
  --out <目录>            保存目录，默认 ./example
  --types <扩展名列表>    要下载的类型，默认 ppt,pptx,pdf；填 all 表示常见文档类型
  --cookie <字符串>       直接传入 Cookie 请求头（"k=v; k2=v2"）
  --cookie-file <文件>    Cookie 文件，支持原始 Cookie 头、cURL 文本或 JSON
                         （默认依次查找 .chaoxing/cookies.json、.chaoxing/cookie.txt）
  --cdp <端口|地址>       从已开启开发者工具端口的 Chrome 读取 Cookie
  --save-cookies <文件>   使用 --cdp 时把学习通 Cookie 另存为 JSON
  --overwrite             覆盖已存在的同名文件
  --dry-run               只列出发现的附件，不下载
  --objectids <id,id>     只处理这些 attachment objectid（配合 --types all 使用）
  --result-file <文件>    把最终结果 JSON 另存到文件，便于程序读取
  --json                  最后输出机器可读的结果 JSON
  --verbose               打印每个卡片页的扫描情况
  --retries <次数>        单个请求失败后的重试次数，默认 2
  --help                  显示本帮助

说明:
  1. 链接需形如 https://mooc1.chaoxing.com/mycourse/studentstudy?...&chapterId=...
  2. Cookie 必须来自已登录的学习通账号；也可以用 chaoxing-login.js 扫码得到。
  3. 每个链接的章节都会请求 knowledge/cards 接口，逐个解析 PPT/PDF 附件，
     再通过 ananas/status 接口取得平台原文件下载地址。
  4. 下载结果会按章节打印；失败时会给出明确原因和退出码。

退出码: 0 成功；1 部分/全部失败；2 未登录或登录已过期。
`;

/* ------------------------------------------------------------------ */
/* 参数解析                                                            */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const options = {
    out: path.join(__dirname, 'example'),
    types: [...DEFAULT_TYPES],
    cookie: null,
    cookieFile: null,
    cdp: null,
    saveCookies: null,
    overwrite: false,
    dryRun: false,
    json: false,
    retries: 2,
    objectids: null,
    resultFile: null,
    urls: [],
    help: false,
    verbose: false,
  };

  const valueOf = (arg, index) => {
    if (index + 1 >= argv.length) throw new Error(`选项 ${arg} 缺少参数`);
    return argv[index + 1];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--out') {
      options.out = valueOf(arg, i);
      i += 1;
    } else if (arg === '--types') {
      const value = valueOf(arg, i).toLowerCase();
      i += 1;
      options.types =
        value === 'all'
          ? [...ALL_DOC_TYPES]
          : value
              .split(',')
              .map((item) => item.trim().replace(/^\./, ''))
              .filter(Boolean);
      if (!options.types.length) throw new Error('--types 不能为空');
    } else if (arg === '--cookie') {
      options.cookie = valueOf(arg, i);
      i += 1;
    } else if (arg === '--cookie-file') {
      options.cookieFile = valueOf(arg, i);
      i += 1;
    } else if (arg === '--cdp') {
      options.cdp = valueOf(arg, i);
      i += 1;
    } else if (arg === '--save-cookies') {
      options.saveCookies = valueOf(arg, i);
      i += 1;
    } else if (arg === '--overwrite') {
      options.overwrite = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--objectids') {
      const value = valueOf(arg, i);
      i += 1;
      options.objectids = new Set(
        value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      );
    } else if (arg === '--result-file') {
      options.resultFile = valueOf(arg, i);
      i += 1;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--verbose' || arg === '-v') {
      options.verbose = true;
    } else if (arg === '--retries') {
      const value = Number(valueOf(arg, i));
      i += 1;
      if (!Number.isInteger(value) || value < 0) throw new Error('--retries 需要非负整数');
      options.retries = value;
    } else if (arg.startsWith('--')) {
      throw new Error(`未知选项: ${arg}`);
    } else {
      options.urls.push(arg);
    }
  }
  return options;
}

/* ------------------------------------------------------------------ */
/* URL、Cookie 与 Session                                              */
/* ------------------------------------------------------------------ */

function parseChaoxingUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error(`不是合法的链接: ${input}`);
  }
  if (!isChaoxingHost(url.hostname)) {
    throw new Error(`链接不是学习通域名: ${url.hostname}`);
  }

  const lookup = (...names) => {
    for (const name of names) {
      for (const [key, value] of url.searchParams.entries()) {
        if (key.toLowerCase() === name.toLowerCase() && value !== '') return value;
      }
    }
    return '';
  };

  const chapterId = lookup('chapterId', 'knowledgeid', 'knowledgeId');
  const courseId = lookup('courseId', 'courseid');
  const clazzid = lookup('clazzid', 'clazzId');
  const cpi = lookup('cpi');
  if (!chapterId) throw new Error(`链接里找不到 chapterId/knowledgeId: ${input}`);

  return {
    source: input,
    url,
    chapterId,
    courseId,
    clazzid,
    cpi,
    mooc2: lookup('mooc2') || '1',
    referer: url.toString(),
  };
}

async function loadCookieJar(options) {
  if (options.cookie) return { jar: CookieJar.fromString(options.cookie), source: '--cookie' };

  if (options.cdp) {
    const base = normalizeCdpEndpoint(options.cdp);
    await waitForCdp(base);
    let targets = await getCdpJson(base, '/json/list');
    let target = targets.find((item) => item.type === 'page') || targets[0];
    if (!target) target = await openTarget(base, 'about:blank');
    const cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.connect();
    try {
      await cdp.send('Network.enable');
      const result = await cdp.send('Network.getAllCookies');
      const cookies = result.cookies.filter((cookie) =>
        isChaoxingHost(String(cookie.domain || '').replace(/^\./, ''))
      );
      if (options.saveCookies) {
        const jar = new CookieJar(cookies);
        await fsp.mkdir(path.dirname(path.resolve(options.saveCookies)), { recursive: true });
        await fsp.writeFile(path.resolve(options.saveCookies), JSON.stringify(jar.toPlaywrightJson(), null, 2), {
          mode: 0o600,
        });
      }
      return { jar: new CookieJar(cookies), source: `CDP ${base}` };
    } finally {
      cdp.close();
    }
  }

  if (options.cookieFile) {
    const file = path.resolve(options.cookieFile);
    if (!fs.existsSync(file)) throw new Error(`找不到 Cookie 文件: ${file}`);
    return { jar: CookieJar.fromFile(file), source: file };
  }

  if (process.env.CHAOXING_COOKIE) {
    return { jar: CookieJar.fromString(process.env.CHAOXING_COOKIE), source: '环境变量 CHAOXING_COOKIE' };
  }

  for (const name of ['cookies.json', 'cookie.txt']) {
    const defaultFile = path.join(__dirname, '.chaoxing', name);
    if (fs.existsSync(defaultFile)) {
      return { jar: CookieJar.fromFile(defaultFile), source: defaultFile };
    }
  }

  const error = new Error(
    '没有登录 Cookie。请先运行: node chaoxing-login.js （扫码登录，会把 Cookie 存到 .chaoxing/cookies.json），' +
      '或者用 --cookie / --cookie-file / --cdp 提供登录状态。'
  );
  error.code = 'NEED_LOGIN';
  throw error;
}

async function validateSession(jar) {
  try {
    const response = await request('https://sso.chaoxing.com/apis/login/userLogin4Uname.do', {
      jar,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01' },
      timeout: 15000,
    });
    if (!response.ok) {
      return { state: 'unknown', message: `验证接口 HTTP ${response.status}` };
    }
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { state: 'unknown', message: '验证接口返回非 JSON' };
    }
    if (data.result === 1) {
      return {
        state: 'ok',
        uid: data.msg && data.msg.puid ? String(data.msg.puid) : '',
        name: data.msg ? data.msg.name || data.msg.userName || '' : '',
      };
    }
    return { state: 'expired', message: data.msg ? String(data.msg) : '登录状态无效' };
  } catch (error) {
    return { state: 'unknown', message: error.message };
  }
}

/* ------------------------------------------------------------------ */
/* HTML / JSON 解析                                                    */
/* ------------------------------------------------------------------ */

function decodeHtmlEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    const lowered = code.toLowerCase();
    if (lowered === 'amp') return '&';
    if (lowered === 'lt') return '<';
    if (lowered === 'gt') return '>';
    if (lowered === 'quot') return '"';
    if (lowered === 'apos' || lowered === '#39') return "'";
    if (lowered === 'nbsp') return ' ';
    if (lowered.startsWith('#x')) {
      const value = Number.parseInt(lowered.slice(2), 16);
      return Number.isFinite(value) ? String.fromCodePoint(value) : match;
    }
    if (lowered.startsWith('#')) {
      const value = Number.parseInt(lowered.slice(1), 10);
      return Number.isFinite(value) ? String.fromCodePoint(value) : match;
    }
    return match;
  });
}

function getAttr(tag, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = tag.match(new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  if (!match) return null;
  return decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '');
}

function extractBalancedJson(text, start) {
  if (text[start] !== '{') return null;
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function inferExtension(name, type, className = '') {
  let value = String(type || '').trim().toLowerCase();
  const hadDot = value.startsWith('.');
  if (hadDot) value = value.slice(1);
  if (value) {
    const candidates = value.split(/[;,]/)[0].trim();
    if (/^[a-z0-9]{2,6}$/.test(candidates)) {
      if (hadDot || KNOWN_EXTENSIONS.has(candidates) || !CATEGORY_TYPES.has(candidates)) return candidates;
    }
  }
  const fromName = /\.([a-z0-9]{2,6})$/i.exec(String(name || ''));
  if (fromName) return fromName[1].toLowerCase();
  const fromClass = String(className || '').toLowerCase();
  if (fromClass.includes('insertdoc-online-pdf')) return 'pdf';
  if (fromClass.includes('insertdoc-online-ppt')) return 'ppt';
  return '';
}

function makeAttachment(raw, source) {
  const objectid = String(raw.objectid || raw.objectId || raw.objectidStr || '').trim();
  if (!objectid) return null;
  const name = String(raw.name || raw.title || raw.filename || raw.fileName || '').trim();
  const type = String(raw.type || raw.extension || raw.ext || '').trim();
  return {
    objectid,
    name,
    type,
    extension: inferExtension(name, type, raw.className || ''),
    source,
  };
}

function collectMArgAttachments(root, add) {
  const visited = new WeakSet();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }

    const property = node.property && typeof node.property === 'object' ? node.property : null;
    const pick = (...values) => {
      for (const value of values) {
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (typeof value === 'number') return String(value);
      }
      return '';
    };
    const objectid = pick(node.objectid, node.objectId, property && property.objectid, property && property.objectId);
    const name = pick(
      node.name,
      node.title,
      node.filename,
      node.fileName,
      property && property.name,
      property && property.title,
      property && property.filename
    );
    const type = pick(
      property && property.type,
      property && property.extension,
      node.extension,
      node.ext,
      node.type
    );

    if (objectid && (name || type)) {
      add(makeAttachment({ objectid, name, type }, 'mArg'));
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value);
    }
  };
  visit(root);
}

function parseCardsHtml(html) {
  const result = {
    notOpen: /章节未开放/.test(html),
    title: null,
    attachments: [],
    hasMArg: false,
    looksLikeLogin:
      /用户登录/.test(html) && /passport2\.chaoxing\.com\/login|id=["']login/i.test(html),
  };
  const attachments = new Map();
  const add = (item) => {
    if (!item) return;
    const existing = attachments.get(item.objectid);
    if (!existing) {
      attachments.set(item.objectid, item);
      return;
    }
    if (!existing.name && item.name) existing.name = item.name;
    if (!existing.type && item.type) existing.type = item.type;
    if (!existing.extension && item.extension) existing.extension = item.extension;
  };

  const iframeRegex = /<iframe\b[^>]*>/gi;
  let iframeMatch;
  while ((iframeMatch = iframeRegex.exec(html)) !== null) {
    const tag = iframeMatch[0];
    const className = getAttr(tag, 'class') || '';
    const isAttachment = /insertdoc-online-(pdf|ppt)/i.test(className) || /ans-attach-online/i.test(className);
    if (!isAttachment) continue;
    const dataText = getAttr(tag, 'data');
    let data = {};
    if (dataText) {
      try {
        data = JSON.parse(dataText);
      } catch {
        data = {};
      }
    }
    const item = makeAttachment(
      {
        objectid: data.objectid || getAttr(tag, 'objectid') || data.objectId,
        name: data.name || getAttr(tag, 'name'),
        type: data.type || getAttr(tag, 'type'),
        className,
      },
      'iframe'
    );
    if (item) {
      if (!item.extension) item.extension = inferExtension(item.name, item.type, className);
      add(item);
    }
  }

  const mArgIndex = html.search(/mArg\s*=\s*\{/);
  if (mArgIndex >= 0) {
    const brace = html.indexOf('{', mArgIndex);
    const jsonText = extractBalancedJson(html, brace);
    if (jsonText) {
      try {
        const data = JSON.parse(jsonText);
        result.hasMArg = true;
        if (data && data.defaults && data.defaults.title) result.title = String(data.defaults.title);
        collectMArgAttachments(data, (item) => {
          if (item) add(item);
        });
      } catch {
        /* 页面里还有别的脚本，解析失败时退回 iframe 数据即可 */
      }
    }
  }

  result.attachments = [...attachments.values()];
  return result;
}

function sanitizeFilename(input) {
  let name = String(input || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!name) name = 'file';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) name = `_${name}`;
  if (name.length > 150) {
    const ext = path.extname(name);
    const stemLength = 150 - ext.length;
    name = `${name.slice(0, Math.max(1, stemLength))}${ext}`;
  }
  return name;
}

function parseContentDisposition(value) {
  if (!value) return '';
  const star = /filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;]+)/i.exec(value);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
    } catch {
      /* ignore */
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(value);
  if (plain) {
    const text = (plain[1] ?? plain[2] ?? '').trim();
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  }
  return '';
}

function extOf(nameOrType) {
  return String(nameOrType || '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '');
}

/* ------------------------------------------------------------------ */
/* 网络操作                                                            */
/* ------------------------------------------------------------------ */

async function retryable(task, retries, label) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await task(attempt);
    } catch (error) {
      lastError = error;
      if (error.code === 'NEED_LOGIN') throw error;
      if (attempt < retries) {
        await sleep(600 * (attempt + 1));
      }
    }
  }
  throw new Error(`${label}: ${lastError ? lastError.message : '未知错误'}`);
}

function buildCardsUrl(chapter, num, base = `${MOOC_BASE}/mooc-ans/knowledge/cards`) {
  const params = new URLSearchParams({
    clazzid: chapter.clazzid,
    courseid: chapter.courseId,
    knowledgeid: chapter.chapterId,
    num: String(num),
    ut: 's',
    cpi: chapter.cpi || '',
    v: CARD_API_VERSION,
    mooc2: chapter.mooc2 || '1',
    isMicroCourse: 'false',
    editorPreview: '0',
  });
  return `${base}?${params.toString()}`;
}

async function fetchChapterCards(chapter, jar, retries, log) {
  const attachments = new Map();
  let title = '';
  let blocked = false;
  let totalPages = 0;

  const addAll = (items) => {
    let added = 0;
    for (const item of items) {
      if (!item || !item.objectid) continue;
      if (!attachments.has(item.objectid)) {
        attachments.set(item.objectid, item);
        added += 1;
      }
    }
    return added;
  };

  for (let num = 0; num <= MAX_CARD_PAGES; num += 1) {
    const urls = [
      buildCardsUrl(chapter, num),
      buildCardsUrl(chapter, num, `${MOOC_BASE}/knowledge/cards`),
    ];
    let html = null;
    let lastError = null;
    for (const url of urls) {
      try {
        const response = await retryable(
          () =>
            request(url, {
              jar,
              headers: {
                Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                Referer: chapter.referer,
              },
            }),
          retries,
          `读取章节卡片 num=${num}`
        );
        if (response.status === 404) continue;
        if (!response.ok) {
          lastError = new Error(`HTTP ${response.status}`);
          continue;
        }
        html = await response.text();
        break;
      } catch (error) {
        if (error.code === 'NEED_LOGIN') throw error;
        lastError = error;
      }
    }

    if (!html) {
      if (num === 0) throw lastError || new Error('无法读取章节内容');
      break;
    }

    const parsed = parseCardsHtml(html);
    if (parsed.notOpen) {
      blocked = true;
      break;
    }
    if (parsed.looksLikeLogin && parsed.attachments.length === 0 && !parsed.hasMArg) {
      const error = new Error('学习通返回了登录页面，登录状态已失效。');
      error.code = 'NEED_LOGIN';
      throw error;
    }
    if (!title) {
      if (parsed.title) title = parsed.title;
      else {
        const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
        if (titleMatch) title = decodeHtmlEntities(titleMatch[1]).trim();
      }
    }

    totalPages += 1;
    const added = addAll(parsed.attachments);
    if (log) log(`  卡片页 ${num}: 发现 ${parsed.attachments.length} 个对象，新增 ${added} 个`);

    // 不根据“当前页没有附件”提前结束：章节前面的卡片可能只有视频/阅读任务，
    // 后面才出现文档附件。继续检查所有卡片页，按 objectid 去重即可。
  }

  return { title, attachments: [...attachments.values()], blocked, totalPages };
}

function normalizeDownloadUrl(value) {
  if (!value) return '';
  if (value.startsWith('//')) return `https:${value}`;
  const url = new URL(value, `${MOOC_BASE}/`);
  if (url.protocol === 'http:') url.protocol = 'https:';
  return url.toString();
}

async function getAttachmentStatus(attachment, chapter, jar, retries) {
  return retryable(
    async () => {
      const url = `${MOOC_BASE}/ananas/status/${encodeURIComponent(attachment.objectid)}?flag=normal&_=${Date.now()}`;
      let response = await request(url, {
        jar,
        headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: chapter.referer,
        },
      });
      let text = await response.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        if (/passport2\.chaoxing\.com|用户登录/i.test(text)) {
          const error = new Error('登录状态已失效');
          error.code = 'NEED_LOGIN';
          throw error;
        }
        throw new Error(`状态接口返回非 JSON (HTTP ${response.status}): ${text.slice(0, 160)}`);
      }
      if (!response.ok || data.status !== 'success') {
        throw new Error(
          `状态接口失败: ${data.status || data.msg || `HTTP ${response.status}`} ${data.error || ''}`.trim()
        );
      }
      if (!data.download && !data.pdf) {
        throw new Error(`平台尚未生成下载地址: ${JSON.stringify(data).slice(0, 200)}`);
      }
      return data;
    },
    retries,
    `获取附件状态 ${attachment.name || attachment.objectid}`
  );
}

function magicLooksLikeExtension(buffer, extension) {
  if (!buffer || buffer.length < 4) return { ok: false, note: '文件太小' };
  const head = buffer.subarray(0, 8);
  const hex = head.toString('hex').toLowerCase();
  const ascii = head.toString('latin1');
  if (extension === 'pdf') {
    return { ok: ascii.startsWith('%PDF'), note: ascii.startsWith('%PDF') ? '' : '不是 PDF 文件头' };
  }
  if (extension === 'pptx' || extension === 'docx' || extension === 'xlsx') {
    const ok = ascii.startsWith('PK');
    return { ok, note: ok ? '' : '不是 ZIP/Office Open XML 文件头' };
  }
  if (extension === 'ppt' || extension === 'doc' || extension === 'xls') {
    const ok = ascii.startsWith('PK') || hex.startsWith('d0cf11e0a1b11ae1');
    return { ok, note: ok ? '' : '不是 Office 文件头' };
  }
  if (extension === 'zip' || extension === 'wps') {
    const ok = ascii.startsWith('PK') || hex.startsWith('d0cf11e0a1b11ae1');
    return { ok, note: ok ? '' : '不是压缩包/文档文件头' };
  }
  return { ok: true, note: '' };
}

async function downloadOne(status, attachment, chapter, jar, options) {
  const downloadUrl = normalizeDownloadUrl(status.download || status.pdf || '');
  if (!downloadUrl) throw new Error('状态接口没有可用下载地址');

  let lastError = null;
  for (const useCookies of [true, false]) {
    let response;
    try {
      response = await request(downloadUrl, {
        jar: useCookies ? jar : null,
        headers: {
          Accept: '*/*',
          Referer: chapter.referer,
        },
        timeout: 15 * 60 * 1000,
      });
    } catch (error) {
      lastError = error;
      if (error.code === 'NEED_LOGIN') throw error;
      continue;
    }
    if (!response.ok) {
      lastError = new Error(`下载地址 HTTP ${response.status}`);
      await response.arrayBuffer().catch(() => {});
      continue;
    }
    const contentType = response.headers.get('content-type') || '';
    if (/text\/html|application\/json/i.test(contentType)) {
      const text = await response.text();
      lastError = new Error(`下载地址返回网页而不是文件: ${text.slice(0, 120).replace(/\s+/g, ' ')}`);
      continue;
    }
    return { response, downloadUrl };
  }
  throw lastError || new Error('下载失败');
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`参数错误: ${error.message}`);
    console.error('运行 node chaoxing-download.js --help 查看用法。');
    process.exitCode = 1;
    return;
  }

  if (options.help) {
    console.log(HELP);
    return;
  }
  if (!options.urls.length) {
    console.error('没有提供学习通章节链接。');
    console.error('运行 node chaoxing-download.js --help 查看用法。');
    process.exitCode = 1;
    return;
  }

  let jar;
  let cookieSource;
  try {
    ({ jar, source: cookieSource } = await loadCookieJar(options));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.code === 'NEED_LOGIN' ? 2 : 1;
    return;
  }

  console.log(`Cookie 来源: ${cookieSource}`);
  const session = await validateSession(jar);
  if (session.state === 'expired') {
    console.error('学习通登录状态已过期。请重新运行 node chaoxing-login.js 扫码登录，或重新提供 Cookie。');
    process.exitCode = 2;
    return;
  }
  if (session.state === 'ok') {
    console.log(`登录校验通过${session.name ? `: ${session.name}` : ''}${session.uid ? ` (uid=${session.uid})` : ''}`);
  } else {
    console.warn(`登录校验接口暂时无法确认 (${session.message})，将继续尝试读取章节内容。`);
  }

  const outDir = path.resolve(options.out);
  if (!options.dryRun) await fsp.mkdir(outDir, { recursive: true });

  const summary = {
    outDir,
    cookieSource,
    dryRun: options.dryRun,
    types: options.types,
    chapters: [],
    downloaded: [],
    skipped: [],
    failed: [],
  };
  let hadAuthError = false;

  for (const rawUrl of options.urls) {
    let chapter;
    try {
      chapter = parseChaoxingUrl(rawUrl);
    } catch (error) {
      console.error(`\n[链接] ${error.message}`);
      summary.failed.push({ url: rawUrl, error: error.message });
      continue;
    }

    console.log(`\n[章节] chapterId=${chapter.chapterId} courseId=${chapter.courseId} clazzid=${chapter.clazzid}`);
    const chapterSummary = {
      url: rawUrl,
      chapterId: chapter.chapterId,
      title: '',
      attachments: [],
      saved: [],
      skipped: [],
      failed: [],
    };
    summary.chapters.push(chapterSummary);

    let cards;
    try {
      cards = await fetchChapterCards(chapter, jar, options.retries, options.verbose ? console.log : null);
    } catch (error) {
      const message = error.code === 'NEED_LOGIN' ? '登录状态失效，无法读取章节。' : `读取章节失败: ${error.message}`;
      console.error(`  ${message}`);
      chapterSummary.failed.push({ type: 'chapter', error: error.message });
      summary.failed.push({ url: rawUrl, error: message });
      if (error.code === 'NEED_LOGIN') {
        hadAuthError = true;
        break;
      }
      continue;
    }

    chapterSummary.title = cards.title || '';
    if (cards.title) console.log(`  章节标题: ${cards.title}`);
    if (cards.blocked) {
      console.warn('  该章节尚未开放，跳过。');
      chapterSummary.failed.push({ type: 'chapter', error: '章节未开放' });
      continue;
    }
    if (!cards.attachments.length) {
      console.log('  没有发现文档附件。');
      continue;
    }

    const documents = [];
    for (const attachment of cards.attachments) {
      const extension = attachment.extension || inferExtension(attachment.name, attachment.type);
      attachment.extension = extension;
      if (!extension) {
        console.log(`  [跳过] 无法判断附件类型: ${attachment.name || attachment.objectid}`);
        continue;
      }
      if (!options.types.includes(extension)) continue;
      if (options.objectids && options.objectids.size && !options.objectids.has(attachment.objectid)) {
        continue;
      }
      documents.push(attachment);
    }
    chapterSummary.attachments = cards.attachments;
    if (!documents.length) {
      const seenTypes = [...new Set(cards.attachments.map((item) => item.extension || 'unknown'))].join(', ');
      console.log(`  没有符合类型的文档（当前类型: ${options.types.join(', ')}；发现: ${seenTypes || '无'}）。`);
      continue;
    }

    console.log(`  发现 ${documents.length} 个符合类型的文档。`);
    const usedNames = new Set();
    for (const attachment of documents) {
      const label = attachment.name || attachment.objectid;
      try {
        const status = await getAttachmentStatus(attachment, chapter, jar, options.retries);
        const rawName =
          attachment.name ||
          status.filename ||
          `${chapter.chapterId}_${attachment.objectid}.${attachment.extension}`;
        let extension =
          path.extname(rawName).slice(1).toLowerCase() ||
          attachment.extension ||
          extOf(status.filename);
        let name = sanitizeFilename(rawName);
        if (!path.extname(name) && extension) name += `.${extension}`;
        // 同名文件在本次运行中加序号，避免互相覆盖。
        let candidate = name;
        let counter = 2;
        while (usedNames.has(candidate.toLowerCase())) {
          const parsed = path.parse(name);
          candidate = `${parsed.name} (${counter})${parsed.ext}`;
          counter += 1;
        }
        usedNames.add(candidate.toLowerCase());
        const dest = path.join(outDir, candidate);

        const item = {
          objectid: attachment.objectid,
          name: attachment.name,
          file: candidate,
          source: attachment.source,
          type: extension,
          downloadUrl: status.download || status.pdf || '',
        };

        if (options.dryRun) {
          console.log(`  [dry-run] ${attachment.name || attachment.objectid} -> ${candidate}`);
          chapterSummary.attachments.push(item);
          continue;
        }

        if (!options.overwrite) {
          try {
            const stat = await fsp.stat(dest);
            if (stat.isFile() && stat.size > 0) {
              console.log(`  [跳过] 已存在: ${candidate}`);
              chapterSummary.skipped.push({ file: candidate, objectid: attachment.objectid });
              summary.skipped.push({ url: rawUrl, file: candidate, objectid: attachment.objectid });
              continue;
            }
          } catch {
            /* 文件不存在，继续 */
          }
        }

        const { response } = await downloadOne(status, attachment, chapter, jar, options);
        const contentDisposition = parseContentDisposition(response.headers.get('content-disposition'));
        let finalName = candidate;
        // 只有附件信息里完全没有扩展名时，才用服务器响应头补全文件名。
        if (contentDisposition && !path.extname(finalName) && path.extname(contentDisposition)) {
          finalName = sanitizeFilename(contentDisposition);
        }
        const finalExt = path.extname(finalName).slice(1).toLowerCase();
        extension = finalExt || extension;
        const finalDest = path.join(outDir, finalName);
        const tempDest = `${finalDest}.part-${process.pid}`;
        await fsp.mkdir(path.dirname(finalDest), { recursive: true });
        try {
          const nodeStream = Readable.fromWeb(response.body);
          await pipeline(nodeStream, fs.createWriteStream(tempDest));
          const stat = await fsp.stat(tempDest);
          if (!stat.size) throw new Error('下载内容为空');
          const fd = await fsp.open(tempDest, 'r');
          const headBuffer = Buffer.alloc(8);
          const { bytesRead } = await fd.read(headBuffer, 0, 8, 0);
          await fd.close();
          const magic = magicLooksLikeExtension(headBuffer.subarray(0, bytesRead), extension);
          if (!magic.ok) console.warn(`  [提示] ${finalName}: 文件头看起来不像 ${extension} (${magic.note})，仍保留文件以便检查。`);
          await fsp.rename(tempDest, finalDest);
          console.log(`  [已保存] ${finalName} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
          const saved = {
            url: rawUrl,
            objectid: attachment.objectid,
            sourceName: attachment.name,
            file: finalName,
            bytes: stat.size,
          };
          chapterSummary.saved.push(saved);
          summary.downloaded.push(saved);
        } catch (error) {
          await fsp.unlink(tempDest).catch(() => {});
          throw error;
        }
      } catch (error) {
        const message = error.code === 'NEED_LOGIN' ? '登录状态失效' : error.message;
        console.error(`  [失败] ${label}: ${message}`);
        chapterSummary.failed.push({ objectid: attachment.objectid, name: attachment.name, error: message });
        summary.failed.push({ url: rawUrl, objectid: attachment.objectid, name: attachment.name, error: message });
        if (error.code === 'NEED_LOGIN') {
          hadAuthError = true;
          break;
        }
      }
    }
    if (hadAuthError) break;
  }

  console.log(`\n完成: 已下载 ${summary.downloaded.length} 个文件，跳过 ${summary.skipped.length} 个，失败 ${summary.failed.length} 项。`);
  if (summary.downloaded.length) console.log(`保存目录: ${outDir}`);
  if (options.resultFile) {
    await fsp.writeFile(path.resolve(options.resultFile), JSON.stringify(summary, null, 2), 'utf8');
  }
  if (options.json) console.log(JSON.stringify(summary, null, 2));

  if (hadAuthError) process.exitCode = 2;
  else if (summary.failed.length) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`执行失败: ${error.stack || error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  parseChaoxingUrl,
  parseCardsHtml,
  collectMArgAttachments,
  inferExtension,
  sanitizeFilename,
  parseContentDisposition,
  fetchChapterCards,
  getAttachmentStatus,
  buildCardsUrl,
  validateSession,
  magicLooksLikeExtension,
  main,
};
