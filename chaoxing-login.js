#!/usr/bin/env node
'use strict';

/**
 * 学习通扫码登录助手
 *
 * node chaoxing-login.js
 *   -> 启动一个独立的无界面 Chrome，打开学习通登录页，
 *      把登录二维码保存为 .chaoxing/login-qr.png；
 *      用户用「学习通」App 扫码确认后，把 Cookie 保存到 .chaoxing/cookies.json。
 *
 * 也可以连接到已经开启远程调试端口的 Chrome：
 * node chaoxing-login.js --attach 9222
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { spawn } = require('node:child_process');

const lib = require('./lib');
const {
  CookieJar,
  request,
  findChrome,
  normalizeCdpEndpoint,
  CDP,
  waitForCdp,
  getFreePort,
  launchChrome,
  openTarget,
  decodeBase64DataUrl,
  sleep,
  isChaoxingHost,
} = lib;

const LOGIN_URL = 'https://passport2.chaoxing.com/login?fid=&refer=https%3A%2F%2Fi.chaoxing.com';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const HELP = `
学习通扫码登录助手

用法:
  node chaoxing-login.js [选项]

选项:
  --profile <目录>     独立 Chrome 的配置目录，默认 .chaoxing/chrome-profile
  --out <文件>         Cookie 保存位置，默认 .chaoxing/cookies.json
  --qr <文件>          登录二维码图片保存位置，默认 .chaoxing/login-qr.png
  --port <端口>        独立 Chrome 的远程调试端口，默认自动选择
  --attach <端口|地址> 连接到已经开启远程调试的 Chrome（不启动/关闭 Chrome）
  --headful            显示浏览器窗口（默认无界面）
  --chrome <路径>      指定 Chrome/Edge 可执行文件
  --timeout <秒>       等待扫码的超时时间，默认 300
  --open-qr            保存二维码后尝试用系统图片查看器打开
  --keep-open          登录成功后不关闭自动启动的 Chrome
  --help               显示本帮助

说明:
  扫码登录只发生在独立的自动化浏览器中，不会影响你日常浏览器的标签页。
  Cookie 文件等同于学习通登录态，请勿分享；不用时可删除 .chaoxing 目录。
`;

function parseArgs(argv) {
  const options = {
    profile: path.join(__dirname, '.chaoxing', 'chrome-profile'),
    out: path.join(__dirname, '.chaoxing', 'cookies.json'),
    qr: path.join(__dirname, '.chaoxing', 'login-qr.png'),
    port: 0,
    attach: null,
    headful: false,
    chrome: undefined,
    timeout: 300,
    openQr: false,
    keepOpen: false,
    help: false,
  };
  const valueOf = (arg, index) => {
    if (index + 1 >= argv.length) throw new Error(`选项 ${arg} 缺少参数`);
    return argv[index + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--profile') {
      options.profile = valueOf(arg, i);
      i += 1;
    } else if (arg === '--out') {
      options.out = valueOf(arg, i);
      i += 1;
    } else if (arg === '--qr') {
      options.qr = valueOf(arg, i);
      i += 1;
    } else if (arg === '--port') {
      options.port = Number(valueOf(arg, i));
      i += 1;
    } else if (arg === '--attach') {
      options.attach = valueOf(arg, i);
      i += 1;
    } else if (arg === '--headful') {
      options.headful = true;
    } else if (arg === '--chrome') {
      options.chrome = valueOf(arg, i);
      i += 1;
    } else if (arg === '--timeout') {
      options.timeout = Number(valueOf(arg, i));
      i += 1;
    } else if (arg === '--open-qr') {
      options.openQr = true;
    } else if (arg === '--keep-open') {
      options.keepOpen = true;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  if (!Number.isFinite(options.timeout) || options.timeout <= 0) throw new Error('--timeout 需要正数');
  if (options.port && (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)) {
    throw new Error('--port 需要 1-65535 的整数');
  }
  return options;
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(`页面脚本错误: ${result.exceptionDetails.text || 'unknown'}`);
  }
  return result.result ? result.result.value : undefined;
}

const QR_EXPRESSION = `(async () => {
  const img = Array.from(document.images).find((item) => item.src && item.src.includes('/createqr'));
  if (!img) return { exists: false, url: location.href, title: document.title };
  const result = { exists: true, src: img.src, url: location.href, title: document.title };
  try {
    const response = await fetch(img.src, { credentials: 'include', cache: 'no-store' });
    if (!response.ok) return { ...result, error: 'HTTP ' + response.status };
    const blob = await response.blob();
    result.dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    result.error = String(error && error.message ? error.message : error);
  }
  return result;
})()`;

const QR_BOX_EXPRESSION = `(() => {
  const img = Array.from(document.images).find((item) => item.src && item.src.includes('/createqr'));
  if (!img) return null;
  img.scrollIntoView({ block: 'center', inline: 'center' });
  const r = img.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
})()`;

async function getQrImage(cdp, qrFile) {
  const info = await evaluate(cdp, QR_EXPRESSION, true);
  if (!info || !info.exists) return { ready: false, info };
  if (info.dataUrl) {
    await fsp.mkdir(path.dirname(path.resolve(qrFile)), { recursive: true });
    await fsp.writeFile(path.resolve(qrFile), decodeBase64DataUrl(info.dataUrl));
    return { ready: true, src: info.src, info };
  }

  // 浏览器的文件读取失败时，退回到截取二维码元素所在区域。
  try {
    const box = await evaluate(cdp, QR_BOX_EXPRESSION, false);
    if (box && box.width > 20 && box.height > 20) {
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: Math.max(0, box.x), y: Math.max(0, box.y), width: box.width, height: box.height, scale: 1 },
      });
      await fsp.mkdir(path.dirname(path.resolve(qrFile)), { recursive: true });
      await fsp.writeFile(path.resolve(qrFile), Buffer.from(shot.data, 'base64'));
      return { ready: true, src: info.src, info };
    }
  } catch {
    /* fallthrough */
  }
  return { ready: false, src: info.src, info, error: info.error };
}

async function validateCookies(cookies) {
  const jar = new CookieJar(cookies);
  try {
    const response = await request('https://sso.chaoxing.com/apis/login/userLogin4Uname.do', {
      jar,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01' },
      timeout: 15000,
    });
    if (!response.ok) return { ok: false };
    const data = await response.json();
    if (data.result === 1) {
      const msg = data.msg || {};
      return {
        ok: true,
        name: msg.name || msg.userName || '',
        uid: msg.puid ? String(msg.puid) : '',
      };
    }
  } catch {
    /* 网络暂时不可用时继续等待 */
  }
  return { ok: false };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`参数错误: ${error.message}`);
    console.error('运行 node chaoxing-login.js --help 查看用法。');
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    console.log(HELP);
    return;
  }

  const qrFile = path.resolve(options.qr);
  const cookieFile = path.resolve(options.out);
  let base;
  let cdp;
  let browserChild = null;
  let attached = false;
  let finished = false;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    try {
      if (cdp) cdp.close();
    } catch {
      /* ignore */
    }
    if (browserChild && !options.keepOpen) {
      try {
        browserChild.kill();
      } catch {
        /* ignore */
      }
    }
  };
  process.on('SIGINT', () => {
    console.error('\n已取消。');
    cleanup();
    process.exit(130);
  });
  process.on('SIGTERM', cleanup);
  process.on('exit', cleanup);

  try {
    if (options.attach) {
      attached = true;
      base = normalizeCdpEndpoint(options.attach);
      await waitForCdp(base);
    } else {
      const port = options.port || (await getFreePort());
      base = `http://127.0.0.1:${port}`;
      console.log(`启动独立 Chrome (${options.headful ? '有界面' : '无界面'})，调试端口 ${port} ...`);
      browserChild = launchChrome({
        chromePath: findChrome(options.chrome),
        profileDir: path.resolve(options.profile),
        headless: !options.headful,
        port,
      });
      try {
        await waitForCdp(base, 25000);
      } catch (error) {
        throw new Error(
          `Chrome 没有启动成功: ${error.message}\n` +
            '如果当前终端运行在受限环境中（例如某些沙箱），请改用有权限的终端执行。'
        );
      }
    }

    const target = await openTarget(base, 'about:blank');
    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 960,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: USER_AGENT,
      acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
    });
    cdp.send('Page.navigate', { url: LOGIN_URL }).catch(() => {});

    const deadline = Date.now() + options.timeout * 1000;
    let lastSrc = '';
    let lastQrAt = 0;
    let lastNoteAt = 0;
    let qrReady = false;

    while (Date.now() < deadline) {
      await sleep(2000);
      let qr;
      try {
        qr = await getQrImage(cdp, qrFile);
      } catch (error) {
        // 页面还在跳转或刷新，继续重试。
        qr = { ready: false, error: error.message };
      }

      if (qr.ready) {
        if (qr.src !== lastSrc) {
          lastSrc = qr.src;
          lastQrAt = Date.now();
          qrReady = true;
          console.log(`二维码已保存: ${qrFile}`);
          console.log('请用学习通 App 扫描该二维码，并在手机上确认登录。等待中...');
          if (options.openQr) {
            try {
              if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', qrFile], { stdio: 'ignore' });
              else if (process.platform === 'darwin') spawn('open', [qrFile], { stdio: 'ignore' });
              else spawn('xdg-open', [qrFile], { stdio: 'ignore' });
            } catch {
              /* ignore */
            }
          }
        }
      } else if (!qrReady && Date.now() - lastNoteAt > 15000) {
        lastNoteAt = Date.now();
        console.log('正在等待登录页面加载二维码...');
      }

      let cookies = [];
      try {
        const all = await cdp.send('Network.getAllCookies');
        cookies = (all.cookies || []).filter((cookie) =>
          isChaoxingHost(String(cookie.domain || '').replace(/^\./, ''))
        );
      } catch {
        /* 页面刷新时偶发失败，继续 */
      }

      const hasUid = cookies.some((cookie) => cookie.name === '_uid' && cookie.value);
      if (hasUid) {
        const validated = await validateCookies(cookies);
        if (validated.ok) {
          const jar = new CookieJar(cookies);
          await fsp.mkdir(path.dirname(cookieFile), { recursive: true });
          await fsp.writeFile(cookieFile, JSON.stringify(jar.toPlaywrightJson(), null, 2), { mode: 0o600 });
          console.log(
            `登录成功${validated.name ? `: ${validated.name}` : ''}${validated.uid ? ` (uid=${validated.uid})` : ''}`
          );
          console.log(`Cookie 已保存: ${cookieFile} (${cookies.length} 个学习通 Cookie)`);
          finished = true;
          cdp.close();
          if (browserChild && !options.keepOpen) browserChild.kill();
          process.exitCode = 0;
          return;
        }
      }

      // 二维码长时间未变化且仍未登录时刷新页面，避免展示已经过期的二维码。
      if (qrReady && lastQrAt && Date.now() - lastQrAt > 110000) {
        lastQrAt = Date.now();
        lastSrc = '';
        console.log('二维码可能已过期，正在刷新...');
        await cdp.send('Page.reload', { ignoreCache: true }).catch(() => {});
      }
    }

    throw new Error(`等待扫码超时 (${options.timeout} 秒)。请重新运行本命令。`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    if (!finished) cleanup();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`执行失败: ${error.stack || error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, validateCookies };
