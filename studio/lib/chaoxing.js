'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const ROOT = path.resolve(__dirname, '..', '..');
const downloader = require(path.join(ROOT, 'chaoxing-download.js'));
const { CookieJar } = require(path.join(ROOT, 'lib.js'));

const execFileAsync = promisify(execFile);
const DOC_TYPES = new Set(['ppt', 'pptx', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'rtf', 'wps']);
const COOKIE_DIR = path.join(ROOT, '.chaoxing');
const COOKIE_TXT = path.join(COOKIE_DIR, 'cookie.txt');
const COOKIE_JSON = path.join(COOKIE_DIR, 'cookies.json');

function getCookieFile() {
  if (fs.existsSync(COOKIE_JSON)) return COOKIE_JSON;
  if (fs.existsSync(COOKIE_TXT)) return COOKIE_TXT;
  const error = new Error('尚未配置学习通 Cookie');
  error.code = 'COOKIE_MISSING';
  throw error;
}

function loadJar() {
  const file = getCookieFile();
  const jar = CookieJar.fromFile(file);
  if (!jar.cookies.length) {
    const error = new Error('学习通 Cookie 文件为空');
    error.code = 'COOKIE_MISSING';
    throw error;
  }
  return { jar, source: file };
}

async function validate() {
  const { jar } = loadJar();
  return downloader.validateSession(jar);
}

async function saveCookie(input) {
  const text = String(input || '').trim();
  if (!text) {
    const error = new Error('Cookie 不能为空');
    error.code = 'COOKIE_EMPTY';
    throw error;
  }
  const { parseCookieFileText } = require(path.join(ROOT, 'lib.js'));
  let cookies;
  try {
    cookies = parseCookieFileText(text);
  } catch (error) {
    throw new Error(`Cookie 格式无法识别：${error.message}`);
  }
  const jar = new CookieJar(cookies);
  if (!jar.cookies.length) throw new Error('没有从输入中解析到 Cookie');
  const session = await downloader.validateSession(jar);
  if (session.state === 'expired') {
    const error = new Error('Cookie 已过期，或不是已登录学习通账号的 Cookie');
    error.code = 'COOKIE_EXPIRED';
    throw error;
  }
  if (session.state === 'unknown') {
    // The SSO endpoint can be temporarily unavailable. A non-expired, well-formed
    // cookie is still worth saving; the chapter request will tell us if it works.
    console.warn(`[chaoxing] session not confirmed: ${session.message || 'unknown'}`);
  }
  await fs.promises.mkdir(COOKIE_DIR, { recursive: true });
  const header = jar.headerFor('https://mooc1.chaoxing.com');
  if (!header) throw new Error('Cookie 中没有可发送给学习通的登录字段');
  await fs.promises.writeFile(COOKIE_TXT, header, { encoding: 'utf8', mode: 0o600 });
  await fs.promises.writeFile(COOKIE_JSON, JSON.stringify(jar.toPlaywrightJson(), null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  return session;
}

function attachmentList(cards) {
  const list = [];
  for (const attachment of cards.attachments || []) {
    const extension = attachment.extension || downloader.inferExtension(attachment.name, attachment.type);
    if (!extension || !DOC_TYPES.has(String(extension).toLowerCase())) continue;
    list.push({
      objectid: String(attachment.objectid),
      name: attachment.name || `${attachment.objectid}.${extension}`,
      extension: String(extension).toLowerCase(),
      source: attachment.source || '',
    });
  }
  return list;
}

async function inspectLinks(rawUrls) {
  const urls = (rawUrls || []).map((value) => String(value || '').trim()).filter(Boolean);
  if (!urls.length) {
    const error = new Error('请至少提供一个学习通章节链接');
    error.code = 'NO_URLS';
    throw error;
  }
  if (urls.length > 20) throw new Error('一次最多解析 20 个章节链接');
  const { jar } = loadJar();
  const session = await downloader.validateSession(jar);
  if (session.state === 'expired') {
    const error = new Error('学习通登录状态已过期，请重新粘贴 Cookie');
    error.code = 'COOKIE_EXPIRED';
    throw error;
  }

  const results = [];
  for (let index = 0; index < urls.length; index += 1) {
    const rawUrl = urls[index];
    try {
      const chapter = downloader.parseChaoxingUrl(rawUrl);
      const cards = await downloader.fetchChapterCards(chapter, jar, 2, null);
      results.push({
        index,
        url: rawUrl,
        title: cards.title || '',
        blocked: Boolean(cards.blocked),
        documents: attachmentList(cards),
        warning: cards.warning || '',
      });
    } catch (error) {
      results.push({
        index,
        url: rawUrl,
        error: error.code === 'NEED_LOGIN' ? '登录状态失效' : error.message,
      });
    }
  }
  return { session, results };
}

async function downloadSelected({ urls, objectids }) {
  const cleanUrls = [...new Set((urls || []).map((value) => String(value || '').trim()).filter(Boolean))];
  const cleanIds = [...new Set((objectids || []).map((value) => String(value || '').trim()).filter(Boolean))];
  if (!cleanUrls.length) throw new Error('没有可下载的章节链接');
  if (!cleanIds.length) throw new Error('请先勾选要下载的文档');
  const { source } = loadJar();
  const tmpDir = path.join(ROOT, '.studio', 'tmp');
  const resultFile = path.join(tmpDir, `download-${Date.now()}-${process.pid}.json`);
  await fs.promises.mkdir(tmpDir, { recursive: true });
  const args = [
    path.join(ROOT, 'chaoxing-download.js'),
    '--types',
    'all',
    '--objectids',
    cleanIds.join(','),
    '--out',
    path.join(ROOT, 'example'),
    '--cookie-file',
    source,
    '--result-file',
    resultFile,
    ...cleanUrls,
  ];
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, args, {
      cwd: ROOT,
      windowsHide: true,
      maxBuffer: 20 * 1024 * 1024,
      timeout: 20 * 60 * 1000,
    });
    const summary = fs.existsSync(resultFile)
      ? JSON.parse(await fs.promises.readFile(resultFile, 'utf8'))
      : null;
    if (!summary) {
      throw new Error('下载器没有返回结果');
    }
    return { summary, stdoutTail: String(stdout).slice(-4000), stderrTail: String(stderr).slice(-4000) };
  } catch (error) {
    const summary = fs.existsSync(resultFile)
      ? JSON.parse(await fs.promises.readFile(resultFile, 'utf8'))
      : null;
    if (summary && (error.code === 1 || error.exitCode === 1)) {
      return {
        summary,
        stdoutTail: String(error.stdout || '').slice(-4000),
        stderrTail: String(error.stderr || '').slice(-4000),
      };
    }
    const stderr = String(error.stderr || '').trim();
    if (error.code === 2 || (error.exitCode === 2)) {
      const authError = new Error('学习通登录状态已过期，请重新粘贴 Cookie');
      authError.code = 'COOKIE_EXPIRED';
      throw authError;
    }
    const wrapped = new Error(stderr ? stderr.slice(-1200) : `下载失败：${error.message}`);
    wrapped.code = 'DOWNLOAD_FAILED';
    throw wrapped;
  } finally {
    fs.promises.rm(resultFile, { force: true }).catch(() => {});
  }
}

function listSourceFiles() {
  const dirs = [
    { dir: path.join(ROOT, 'example'), prefix: 'example' },
    { dir: path.join(ROOT, 'report', 'inputs'), prefix: 'report/inputs' },
  ];
  const allowed = new Set(['.pdf', '.pptx', '.ppt']);
  const rows = [];
  for (const { dir, prefix } of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith('.')) continue;
      const full = path.join(dir, name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      const ext = path.extname(name).toLowerCase();
      if (!allowed.has(ext)) continue;
      rows.push({
        path: `${prefix}/${name}`,
        name,
        ext: ext.slice(1),
        bytes: stat.size,
        mtime: stat.mtimeMs,
        supported: ext === '.pdf' || ext === '.pptx',
      });
    }
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  return rows;
}

function resolveSource(relativePath) {
  const relative = String(relativePath || '').replace(/\\/g, '/');
  const full = path.resolve(ROOT, relative);
  const allowedDirs = [path.join(ROOT, 'example'), path.join(ROOT, 'report', 'inputs')];
  if (!allowedDirs.some((dir) => full === dir || full.startsWith(dir + path.sep))) {
    throw new Error('不允许的课件路径');
  }
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new Error('课件文件不存在');
  const ext = path.extname(full).toLowerCase();
  if (!['.pdf', '.pptx'].includes(ext)) {
    throw new Error('报告生成只支持 PDF 和 PPTX 课件；旧版 .ppt 请先转换');
  }
  return { full, ext: ext.slice(1), name: path.basename(full) };
}

module.exports = {
  getCookieFile,
  loadJar,
  validate,
  saveCookie,
  inspectLinks,
  downloadSelected,
  listSourceFiles,
  resolveSource,
};
