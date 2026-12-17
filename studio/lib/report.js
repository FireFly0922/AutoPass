'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const ROOT = path.resolve(__dirname, '..', '..');
const execFileAsync = promisify(execFile);
const inko = require('./inko');
const deepseek = require('./deepseek');
const settings = require('./settings');
const chaoxing = require('./chaoxing');
const { decodeBase64DataUrl } = require(path.join(ROOT, 'lib.js'));

const JOBS_DIR = path.join(ROOT, '.studio', 'jobs');
const SAFE = JSON.parse(fs.readFileSync(path.join(ROOT, 'report', 'safe_area.json'), 'utf8'));
const BACKGROUND = path.join(ROOT, 'report', 'work', 'page1_background.png');
const EXTRACT_MEDIA = path.join(__dirname, '..', 'scripts', 'extract_media.py');
const COMPOSE_SCRIPT = path.join(__dirname, '..', 'scripts', 'compose_studio.py');
const jobs = new Map();
let queue = Promise.resolve();
let pythonCommand = null;

function python() {
  if (pythonCommand) return pythonCommand;
  pythonCommand = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  return pythonCommand;
}

async function runPython(args, timeoutMs = 30 * 60 * 1000) {
  try {
    const { stdout, stderr } = await execFileAsync(python(), ['-X', 'utf8', ...args], {
      cwd: ROOT,
      windowsHide: true,
      maxBuffer: 100 * 1024 * 1024,
      timeout: timeoutMs,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
      },
    });
    return { stdout, stderr };
  } catch (error) {
    const stderr = String(error.stderr || '').trim();
    const stdout = String(error.stdout || '').trim();
    throw new Error(stderr || stdout || error.message);
  }
}

function touch(job, stage, message, progress) {
  job.stage = stage;
  job.message = message;
  if (typeof progress === 'number') job.progress = progress;
  job.updatedAt = Date.now();
}

function dataUrlMime(dataUrl) {
  const match = /^data:([^;,]+)[;,]/.exec(String(dataUrl || ''));
  return match ? match[1].toLowerCase() : '';
}

function extensionForMime(mime) {
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/gif') return '.gif';
  return '.jpg';
}

function saveDataImages(jobDir, dataImages) {
  if (!Array.isArray(dataImages) || !dataImages.length) {
    throw new Error('请先上传手写实验数据图');
  }
  if (dataImages.length > 8) throw new Error('一次最多上传 8 张手写数据图');
  const files = [];
  const inputDir = path.join(jobDir, 'inputs');
  fs.mkdirSync(inputDir, { recursive: true });
  for (let index = 0; index < dataImages.length; index += 1) {
    const item = dataImages[index];
    const dataUrl = typeof item === 'string' ? item : item?.dataUrl;
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      throw new Error('手写数据图格式不正确');
    }
    const mime = dataUrlMime(dataUrl);
    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'].includes(mime)) {
      throw new Error(`不支持的数据图格式：${mime || '未知'}`);
    }
    const buffer = decodeBase64DataUrl(dataUrl);
    if (buffer.length > 35 * 1024 * 1024) throw new Error('单张手写数据图不能超过 35MB');
    const file = path.join(inputDir, `data-${index + 1}${extensionForMime(mime)}`);
    fs.writeFileSync(file, buffer);
    files.push(file);
  }
  return files;
}

function buildSystemPrompt(model) {
  const formulaRule =
    model === 'logic-1'
      ? '6. 报告中的公式用 $...$ 包裹成行内 LaTeX，例如 $A_v=-\\frac{R_f}{R_1}$。只使用基础命令（frac、times、approx、Omega、mu、parallel、infty、int、delta、sum、to、cdot、pm、le、ge、neq、angle、propto 等）；完全不要使用 \\text、\\operatorname、\\begin、\\end、矩阵或多行公式环境。特别注意：百分号不能写进公式，不要在 $...$ 内使用 %、\\% 或 ％；把百分数作为普通文字写在公式外，例如“相对误差为 3.2%”。电阻单位要写在公式里（如 $R_f=100k\\Omega$、$R_1=10k\\Omega$），或者直接写中文“千欧”；不要在公式外写 kΩ、Ω、μF 等希腊单位。'
      : '6. 这份报告要用纯文字字迹书写：不要使用 $ 或任何 LaTeX 标记，也不要使用希腊字母或上下标符号。公式用普通文字表达，例如 Uo=-(Rf/R1)Ui；需要 Ω 时写“欧”，需要 μ 时写 u，误差用中文表示。';
  return [
    '你是一名大学电子技术实验报告撰写助手。用户会提供某次实验的课程课件，以及手写实验原始记录图。你的任务是把这些材料整理成一份可以直接誊写的实验报告正文。',
    '输出要求：',
    '1. 只输出报告正文。不要写封面、标题、姓名、学号、学院、班级、日期、教师、成绩等表头；不要写“以下是报告”等开场白；不要使用 Markdown 标题符号（#）、加粗（**）、代码块或表格。',
    '2. 正文结构固定为：一、实验目的；二、实验原理；三、实验器材与步骤；四、实验数据记录；五、数据处理与误差分析；六、实验结论。直接从“一、实验目的”开始。',
    '3. 手写原始记录图是实测数据的唯一依据。第四部分必须逐项保留实测数值、单位、正负号和测量点数量，不得修改、补造、取整或遗漏。看不清的数值标注“（字迹不清）”，不要猜测。',
    '4. 课件中的理论公式、理论值和实验步骤可以用来计算和比较，但不能替代手写实测值。第五部分要计算实测增益、理论值和相对误差；误差明显偏大时如实分析，不得为了好看改动数据。',
    '5. 只依据提供的课件和手写记录写报告。没有测量数据的实验项目不要编造数据；课件包含多个实验时，根据手写记录选择对应实验。不要记录手写图上的个人身份信息。',
    formulaRule,
    '7. 语言简洁、通顺、适合手写；第四部分的数据按行列出，每个测量点单独一行，不要用表格。报告正文控制在约 1200 到 2500 个汉字，完整覆盖六个部分。',
    '8. 只输出报告正文，不要输出解释、提示词、AI 相关字样或额外格式。',
    '9. 写报告前做一次数据自检：如果同一测量点同时记录了输入、输出和增益，检查“输出 ÷ 输入”是否与记录的增益一致。若不一致，回看手写图重新确认数字（特别是小数点后的位数），不要把同一行中互相矛盾的数字一起写进正文。手写记录没有标记的符号不要自行添加；记录上原有的负号要保留。',
  ].join('\n');
}

function imageDataUrl(file) {
  const ext = path.extname(file).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

function imageBlock(file) {
  return { type: 'image_url', image_url: { url: imageDataUrl(file) } };
}

function buildUserContent(assets, dataImagePaths, model) {
  const parts = [];
  parts.push({
    type: 'text',
    text: `以下是实验资料。课件文件共 ${assets.pageCount || 0} 页。请仔细阅读课件页面、页面文字（如有）以及最后的手写原始记录图。`,
  });
  if (assets.kind === 'pdf') {
    for (const page of assets.pages || []) {
      const label = `课件第 ${page.index} 页：`;
      parts.push({ type: 'text', text: label });
      parts.push(imageBlock(page.path));
    }
    if (assets.truncated) {
      parts.push({ type: 'text', text: '提示：课件页数超过 60 页，后面未附上的页面请不要凭空补写。' });
    }
  } else if (assets.kind === 'pptx') {
    for (const slide of assets.slides || []) {
      const text = (slide.text || '').trim();
      parts.push({
        type: 'text',
        text: `课件第 ${slide.index} 页文字：\n${text ? text.slice(0, 1800) : '（没有可提取的文字）'}`,
      });
      for (const image of slide.images || []) {
        parts.push({ type: 'text', text: `第 ${slide.index} 页中的图片 ${image.index}：` });
        parts.push(imageBlock(image.path));
      }
    }
  }
  parts.push({ type: 'text', text: '以下是实验手写数据原始记录图（按顺序）：' });
  for (let index = 0; index < dataImagePaths.length; index += 1) {
    parts.push({ type: 'text', text: `手写原始记录第 ${index + 1} 张：` });
    parts.push(imageBlock(dataImagePaths[index]));
  }
  parts.push({ type: 'text', text: '请开始输出报告正文，直接从“一、实验目的”开始。' });
  return parts;
}

function cleanDraft(raw) {
  let text = String(raw || '').replace(/\r\n?/g, '\n').trim();
  text = text.replace(/^```[a-zA-Z0-9_-]*\s*$/gm, '');
  text = text.replace(/^```\s*$/gm, '');
  let lines = text.split('\n').map((line) => line.trim());
  lines = lines.map((line) => line.replace(/^#{1,6}\s*/, ''));
  lines = lines.map((line) => line.replace(/\*\*/g, '').replace(/__/g, ''));
  lines = lines.filter((line) => {
    if (!line) return false;
    if (/^[-*_]{3,}$/.test(line)) return false;
    if (/^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?$/.test(line)) return false;
    return true;
  });
  lines = lines.map((line) => {
    if (line.startsWith('|') || line.endsWith('|')) {
      const cells = line.split('|').map((cell) => cell.trim()).filter(Boolean);
      return cells.length ? cells.join('，') : '';
    }
    return line;
  });
  const firstSection = lines.findIndex((line) => /^[一二三四五六七八九十]+、/.test(line));
  if (firstSection > 0 && firstSection <= 6) lines = lines.slice(firstSection);
  return lines.filter(Boolean).join('\n').trim();
}

function allPercentErrors(errors) {
  return (errors || []).every((error) => {
    const symbol = String(error.symbol || '');
    return ['%', '\\%', '％'].includes(symbol) || /%/.test(error.message || '');
  });
}

function movePercentSignsOutOfMath(text) {
  let changed = false;
  const result = String(text).replace(/\$([^$]*)\$/g, (match, inner) => {
    if (!/%|\\%|％/.test(inner)) return match;
    changed = true;
    const cleaned = inner.replace(/\\%|％|%/g, '');
    return `$${cleaned}$%`;
  });
  return { text: result, changed };
}

function mapOutsideMath(text, transform) {
  let result = '';
  let last = 0;
  const pattern = /\$([^$]*)\$/g;
  let match;
  while ((match = pattern.exec(text))) {
    result += transform(text.slice(last, match.index));
    result += match[0];
    last = match.index + match[0].length;
  }
  result += transform(text.slice(last));
  return result;
}

function normalizePlainUnits(text) {
  return mapOutsideMath(String(text), (part) =>
    part
      // The chip name is not a microampere quantity.
      .replace(/μA741/g, 'uA741')
      .replace(/[kK]Ω/g, '千欧')
      .replace(/MΩ/g, '兆欧')
      .replace(/Ω/g, '欧')
      .replace(/μF/g, '微法')
      .replace(/μs/g, '微秒')
      .replace(/μA/g, '微安')
      .replace(/μV/g, '微伏')
      .replace(/μ/g, 'u')
  );
}

async function repairUnsupportedMath(draft, errors, model) {
  const errorText = (errors || [])
    .map((error) => `- ${error.message || error.kind || '不支持的符号'}${error.symbol ? `（${error.symbol}）` : ''}`)
    .join('\n');
  const system = [
    '你是手写报告排版修正助手。Inko 手写引擎发现报告中某些数学符号无法书写。',
    '只修正被报错的符号，完全保留原文的数据、单位、实验结构、公式含义和数字，不要增删测量点，也不要重新解释实验。',
    '百分号必须放在公式之外：不要在 $...$ 内使用 %、\\% 或 ％。例如把“$\\delta=3.2\\%$”改为“$\\delta=3.2$，即3.2%”，或把整个百分比写成公式外的普通文字。',
    '不要使用 \\text、\\operatorname、\\begin、\\end 或矩阵环境。',
    '不要输出解释、提示词或 Markdown 标题符号；只输出修正后的完整报告正文。',
  ].join('\n');
  const content = `下面是 Inko 报告原文：\n\n${draft}\n\nInko 报告的错误：\n${errorText}\n\n请输出修正后的完整报告正文。`;
  const result = await deepseek.chat({ system, content, maxTokens: 24000 });
  if (result.finishReason === 'length') throw new Error('Inko 符号修正输出被截断');
  return cleanDraft(result.content);
}

async function ensureInkoWritable(draft, model, job) {
  let current = draft;
  try {
    let check = await inko.quote(current, model);
    if (check.ok) return current;
    touch(job, '修正排版符号', 'AI 正在修正 Inko 不支持的手写符号', 38);
    try {
      const repaired = await repairUnsupportedMath(current, check.errors, model);
      if (repaired) {
        current = repaired;
        check = await inko.quote(current, model);
        if (check.ok) return current;
      }
    } catch (error) {
      console.warn(`[report] ${job.id}: symbol repair failed: ${error.message}`);
    }
    if (allPercentErrors(check.errors)) {
      const moved = movePercentSignsOutOfMath(current);
      if (moved.changed) {
        current = moved.text;
        check = await inko.quote(current, model);
        if (check.ok) return current;
      }
    }
    const messages = (check.errors || [])
      .map((error) => error.message || error.symbol || '不支持的符号')
      .join('；');
    throw new Error(`Inko 仍不支持报告中的部分符号：${messages || '未知错误'}`);
  } catch (error) {
    if (/Inko 仍不支持|Inko 符号修正输出被截断/.test(error.message)) throw error;
    console.warn(`[report] ${job.id}: quote check failed: ${error.message}`);
    return current;
  }
}

function pageMargins(area) {
  return [area.top, 210 - area.right, 297 - area.bottom, area.left];
}

function makeLayout(text, area, font) {
  return {
    text,
    paperId: 'blank',
    d: {
      size: 4.8,
      line: 1.5,
      indent: 0,
      margins: pageMargins(area),
      style: font.id,
      pen: 'gel|black|0|0',
    },
  };
}

function isSectionHeading(line) {
  return /^[一二三四五六七八九十]+、/.test(line.trim());
}

async function firstPageSplit(text, font) {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error('报告正文为空');
  const safe = SAFE.safe_area_mm;
  const fits = async (count) => {
    const plan = await inko.layout(makeLayout(lines.slice(0, count).join('\n'), safe, font), font.model);
    return Number(plan.pages) === 1 && !Number(plan.unplaced || 0);
  };
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (await fits(middle)) low = middle;
    else high = middle - 1;
  }
  if (low < 1) throw new Error('报告内容无法在第一页正文框内排版');
  while (low > 1 && isSectionHeading(lines[low - 1])) low -= 1;
  return {
    first: lines.slice(0, low).join('\n'),
    rest: lines.slice(low).join('\n'),
    firstLineCount: low,
    totalLineCount: lines.length,
  };
}

async function prepareAssets(job) {
  const result = await runPython([EXTRACT_MEDIA, 'source', job.sourceFile, job.dir]);
  let assets;
  try {
    assets = JSON.parse(String(result.stdout || '').trim());
  } catch {
    throw new Error(`课件解析失败：${(result.stderr || result.stdout || '').slice(-500)}`);
  }
  const dataImages = [];
  for (let index = 0; index < job.dataFiles.length; index += 1) {
    const normalized = path.join(job.dir, 'assets', `data-${index + 1}.jpg`);
    const normalizedResult = await runPython([EXTRACT_MEDIA, 'normalize', job.dataFiles[index], normalized, '1800']);
    let info;
    try {
      info = JSON.parse(String(normalizedResult.stdout || '').trim());
    } catch {
      throw new Error('手写数据图处理失败');
    }
    dataImages.push(info.path);
  }
  await fsp.writeFile(path.join(job.dir, 'assets.json'), JSON.stringify(assets, null, 2), 'utf8');
  return { assets, dataImages };
}

async function processJob(job) {
  try {
    job.status = 'running';
    touch(job, '准备素材', '正在解析课件与手写记录图', 8);

    const { assets, dataImages } = await prepareAssets(job);
    touch(job, 'AI 正在阅读材料', '已提取课件与手写数据，正在调用 DeepSeek 生成报告正文', 22);

    const system = buildSystemPrompt(job.font.model);
    const content = buildUserContent(assets, dataImages, job.font.model);
    let ai = await deepseek.chat({ system, content, maxTokens: 24000 });
    if (ai.finishReason === 'length') {
      touch(job, 'AI 正文较长', '模型输出超长，正在自动精简重试', 24);
      const conciseSystem = `${system}\n10. 上一次输出超长被截断。请自动精简正文，控制在约 1800 个汉字；六个部分和所有原始数据必须齐全，删除重复表达。`;
      ai = await deepseek.chat({ system: conciseSystem, content, maxTokens: 24000 });
    }
    if (!ai.content || !ai.content.trim()) throw new Error('DeepSeek 返回了空的报告正文');
    if (ai.finishReason === 'length') throw new Error('DeepSeek 报告正文两次生成仍被截断，请重试生成');
    let draft = cleanDraft(ai.content);
    if (!draft) throw new Error('DeepSeek 返回的报告正文无法使用');
    if (job.font.model === 'lyric-1' && draft.includes('$')) {
      throw new Error('当前选择的字迹只支持纯文字，但 AI 正文中包含 LaTeX 公式。请改用支持 Logic 1 的字迹，或重试生成纯文字正文。');
    }
    draft = normalizePlainUnits(draft);
    draft = await ensureInkoWritable(draft, job.font.model, job);
    job.draft = draft;
    job.ai = { model: ai.model, usage: ai.usage || null, finishReason: ai.finishReason };
    await fsp.writeFile(path.join(job.dir, 'report_text.txt'), draft, 'utf8');
    await fsp.writeFile(path.join(job.dir, 'ai_raw.txt'), ai.content, 'utf8');
    touch(job, '准备手写排版', '报告正文已生成，正在计算页面分配', 40);

    const split = await firstPageSplit(draft, job.font);
    const page1Layout = makeLayout(split.first, SAFE.safe_area_mm, job.font);
    const continuationLayout = split.rest ? makeLayout(split.rest, SAFE.white_pages_mm, job.font) : null;
    await fsp.writeFile(path.join(job.dir, 'layout-page1.json'), JSON.stringify(page1Layout, null, 2), 'utf8');
    if (continuationLayout) {
      await fsp.writeFile(path.join(job.dir, 'layout-continuation.json'), JSON.stringify(continuationLayout, null, 2), 'utf8');
    }

    touch(job, 'Inko 生成第 1 页', '第 1 页已提交手写生成任务', 48);
    const firstJob = await inko.submitJob(page1Layout, job.font.model, crypto.randomUUID(), job.font.id);
    job.inkoJobs = [{ id: firstJob.id, part: 'page1', status: firstJob.status }];
    await inko.waitForJob(firstJob.id, (state) => {
      const queue = state.queue_position ? `（排队 ${state.queue_position}）` : '';
      touch(job, 'Inko 生成第 1 页', `第 1 页手写任务${state.status}${queue}`, 55);
      job.inkoJobs[0].status = state.status;
    });
    const page1Dir = path.join(job.dir, 'ink', 'page1');
    const page1Files = await inko.downloadJobPages(await inko.api('GET', `/generations/${firstJob.id}`), page1Dir);
    if (page1Files.length !== 1) throw new Error('Inko 第 1 页输出数量异常');

    let continuationFiles = [];
    if (continuationLayout) {
      touch(job, 'Inko 生成续页', '正在生成白纸续页', 68);
      const restJob = await inko.submitJob(continuationLayout, job.font.model, crypto.randomUUID(), job.font.id);
      job.inkoJobs.push({ id: restJob.id, part: 'continuation', status: restJob.status });
      await inko.waitForJob(restJob.id, (state) => {
        const queue = state.queue_position ? `（排队 ${state.queue_position}）` : '';
        touch(job, 'Inko 生成续页', `续页手写任务${state.status}${queue}`, 72);
        job.inkoJobs[1].status = state.status;
      });
      const restDir = path.join(job.dir, 'ink', 'continuation');
      continuationFiles = await inko.downloadJobPages(await inko.api('GET', `/generations/${restJob.id}`), restDir);
      if (!continuationFiles.length) throw new Error('Inko 没有返回续页');
      continuationFiles = continuationFiles
        .map((file) => path.join(restDir, file))
        .sort((a, b) => Number((path.basename(a).match(/\d+/) || [0])[0]) - Number((path.basename(b).match(/\d+/) || [0])[0]));
    }

    touch(job, '合成 PDF', '正在把笔迹叠到记录纸上并写出 PDF', 90);
    const outDir = path.join(job.dir, 'out');
    const outputPdf = path.join(outDir, 'report.pdf');
    const manifest = {
      page1_ink: path.join(page1Dir, page1Files[0]),
      background: BACKGROUND,
      safe_area: path.join(ROOT, 'report', 'safe_area.json'),
      continuation_pages: continuationFiles,
      outdir: outDir,
      pdf: outputPdf,
      title: job.sourceName.replace(/\.[^.]+$/, ''),
    };
    const manifestPath = path.join(job.dir, 'compose.json');
    await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    await runPython([COMPOSE_SCRIPT, manifestPath]);
    if (!fs.existsSync(outputPdf)) throw new Error('未生成最终 PDF');
    job.reportFile = outputPdf;
    job.pages = Array.from({ length: 1 + continuationFiles.length }, (_, index) => `page-${index + 1}.png`);
    job.reportPageCount = job.pages.length;
    job.status = 'succeeded';
    touch(job, '完成', '手写报告已生成', 100);
  } catch (error) {
    job.status = 'failed';
    job.error = error.message || String(error);
    job.stage = '失败';
    job.message = job.error;
    job.updatedAt = Date.now();
    console.error(`[report] ${job.id}: ${job.error}`);
  }
}

function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    message: job.message,
    progress: job.progress,
    sourceName: job.sourceName,
    font: job.font,
    createdAt: new Date(job.createdAt).toISOString(),
    updatedAt: new Date(job.updatedAt).toISOString(),
    draft: job.status === 'failed' ? null : job.draft || null,
    reportReady: Boolean(job.reportFile),
    pages: job.pages || [],
    pageCount: job.reportPageCount || 0,
    ai: job.ai || null,
    error: job.error || null,
  };
}

function getJob(id) {
  const job = jobs.get(id);
  if (!job) return null;
  return publicJob(job);
}

function getJobInternal(id) {
  return jobs.get(id) || null;
}

function startReport({ source, dataImages }) {
  const resolved = chaoxing.resolveSource(source);
  inko.getKey();
  deepseek.resolveKey();
  const font = { ...settings.readSettings().font };
  const id = crypto.randomUUID();
  const dir = path.join(JOBS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const sourceFile = path.join(dir, 'inputs', `source.${resolved.ext}`);
  fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
  fs.copyFileSync(resolved.full, sourceFile);
  const dataFiles = saveDataImages(dir, dataImages);
  const job = {
    id,
    dir,
    sourceName: resolved.name,
    sourceFile,
    dataFiles,
    font,
    status: 'queued',
    stage: '排队中',
    message: '等待上一个任务完成',
    progress: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    draft: null,
    reportFile: null,
    pages: [],
    pageCount: 0,
    error: null,
    inkoJobs: [],
  };
  jobs.set(id, job);
  queue = queue.then(() => processJob(job));
  return { id, job: publicJob(job) };
}

module.exports = {
  startReport,
  getJob,
  getJobInternal,
  cleanDraft,
  buildSystemPrompt,
};
