(function () {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const TAB_NAMES = ['setup', 'fonts', 'download', 'report'];
  const FONT_MODEL_LABEL = {
    'logic-1': 'Logic 1 · 含公式',
    'lyric-1': 'Lyric 1 · 纯文字',
  };

  const ui = {
    appState: null,
    tab: '',
    fonts: { 'logic-1': null, 'lyric-1': null },
    fontLoading: { 'logic-1': false, 'lyric-1': false },
    fontModel: 'logic-1',
    fontRequestSeq: 0,
    fontSaving: false,
    inspecting: false,
    inspectResults: [],
    downloading: false,
    sourceFiles: [],
    pendingSource: null,
    dataImages: [],
    reportJobId: null,
    reportJob: null,
    reportTimer: null,
    reportStarting: false,
    toastTimer: null,
    fontSearchTimer: null,
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function toast(message, kind) {
    const node = byId('toast');
    node.textContent = message;
    node.className = 'toast' + (kind ? ` ${kind}` : '');
    node.classList.add('show');
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => {
      node.classList.remove('show');
    }, 3600);
  }

  function setBusy(button, busy, text) {
    if (!button) return;
    if (busy) {
      if (!button.dataset.idleText) button.dataset.idleText = button.textContent;
      button.disabled = true;
      if (text) button.textContent = text;
    } else {
      button.disabled = false;
      if (button.dataset.idleText) {
        button.textContent = button.dataset.idleText;
        delete button.dataset.idleText;
      }
    }
  }

  async function api(path, options = {}) {
    const opts = { ...options };
    if (opts.body && !(opts.body instanceof FormData)) {
      opts.headers = { ...(opts.headers || {}), 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(opts.body);
    }
    let response;
    try {
      response = await fetch(path, opts);
    } catch (error) {
      throw new Error('无法连接本地服务，请确认工作台仍在运行');
    }
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error(data?.error?.message || `请求失败（HTTP ${response.status}）`);
      error.code = data?.error?.code || 'HTTP_ERROR';
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function setBadge(node, text, kind) {
    if (!node) return;
    node.textContent = text;
    node.className = `badge ${kind || 'neutral'}`;
  }

  function setOpen(details, open) {
    if (details) details.open = Boolean(open);
  }

  function modelLabel(model) {
    return FONT_MODEL_LABEL[model] || model;
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
  }

  function previewUrl(style) {
    const raw = style?.preview?.card || style?.preview?.page || null;
    if (!raw) return null;
    try {
      return new URL(String(raw), 'https://inkotype.com').href;
    } catch {
      return String(raw);
    }
  }

  function findLoadedStyle(font) {
    if (!font) return null;
    const data = ui.fonts[font.model];
    return data?.styles?.find((style) => style.id === font.id) || null;
  }

  function renderTopStatus() {
    const wrap = byId('topStatus');
    const state = ui.appState;
    if (!state) return;
    wrap.replaceChildren();

    const cookie = state.chaoxing;
    let cookieText = '未配置';
    let cookieKind = '';
    if (cookie.valid === true) {
      cookieText = '已登录';
      cookieKind = 'ok';
    } else if (cookie.valid === false && cookie.configured) {
      cookieText = '需更新';
      cookieKind = 'bad';
    } else if (cookie.configured) {
      cookieText = '未验证';
      cookieKind = 'warn';
    }
    wrap.append(statusChip('学习通', cookieText, cookieKind, cookie.message || cookie.name || '学习通登录状态'));

    const inko = state.inko;
    wrap.append(
      statusChip(
        'Inko',
        inko.valid ? '已连接' : inko.configured ? '需检查' : '未配置',
        inko.valid ? 'ok' : inko.configured ? 'bad' : '',
        inko.message || 'Inko 手写服务'
      )
    );

    const deepseek = state.deepseek;
    wrap.append(
      statusChip(
        'DeepSeek',
        deepseek.valid ? '视觉就绪' : deepseek.configured ? '需检查' : '未配置',
        deepseek.valid ? 'ok' : deepseek.configured ? 'bad' : '',
        deepseek.message || deepseek.sourceLabel || 'DeepSeek 视觉模型'
      )
    );
  }

  function statusChip(label, stateText, kind, title) {
    const button = el('button', `status-chip ${kind}`.trim());
    button.type = 'button';
    button.title = title || '';
    button.append(el('span', 'dot'));
    button.append(document.createTextNode(`${label} · ${stateText}`));
    button.addEventListener('click', () => setTab('setup'));
    return button;
  }

  function renderSetup() {
    const state = ui.appState;
    if (!state) return;
    const cookie = state.chaoxing;
    const inko = state.inko;
    const deepseek = state.deepseek;

    if (cookie.valid === true) {
      setBadge(byId('cookieStatus'), '已登录', 'ok');
      byId('cookieDesc').textContent = cookie.name
        ? `当前学习通账号：${cookie.name}。Cookie 已保存，可以直接读取章节。`
        : 'Cookie 已保存，可以直接读取章节。';
      setOpen(byId('cookieDetails'), false);
    } else if (cookie.configured && cookie.valid === false) {
      setBadge(byId('cookieStatus'), '已失效', 'bad');
      byId('cookieDesc').textContent = cookie.message || 'Cookie 已过期，请重新粘贴。';
      setOpen(byId('cookieDetails'), true);
    } else if (cookie.configured) {
      setBadge(byId('cookieStatus'), '已保存 · 未验证', 'warn');
      byId('cookieDesc').textContent = cookie.message || '暂时无法验证登录状态，可以稍后重试。';
      setOpen(byId('cookieDetails'), true);
    } else {
      setBadge(byId('cookieStatus'), '未配置', 'neutral');
      byId('cookieDesc').textContent = '用于下载目标章节的课件文件。';
      setOpen(byId('cookieDetails'), true);
    }

    if (inko.valid) {
      setBadge(byId('inkoStatus'), '已连接', 'ok');
      byId('inkoDesc').textContent = `Inko 已就绪；当前账号有 ${inko.customSeats} 个免费专属字迹席位。`;
      setOpen(byId('inkoDetails'), false);
    } else if (!inko.configured) {
      setBadge(byId('inkoStatus'), '未配置', 'neutral');
      byId('inkoDesc').textContent = '用于选择字迹、生成手写页。';
      setOpen(byId('inkoDetails'), true);
    } else {
      setBadge(byId('inkoStatus'), '需要处理', 'bad');
      byId('inkoDesc').textContent = inko.message || 'Inko API key 暂时无法验证。';
      setOpen(byId('inkoDetails'), true);
    }

    if (deepseek.valid) {
      setBadge(byId('deepseekStatus'), '视觉就绪', 'ok');
      byId('deepseekDesc').textContent = `${deepseek.sourceLabel || '已检测到凭证'} · 模型 ${deepseek.model}（支持图片输入）`;
      setOpen(byId('deepseekDetails'), false);
    } else if (!deepseek.configured) {
      setBadge(byId('deepseekStatus'), '未配置', 'neutral');
      byId('deepseekDesc').textContent = '用于生成实验报告正文。';
      setOpen(byId('deepseekDetails'), true);
    } else {
      setBadge(byId('deepseekStatus'), '不可用', 'bad');
      byId('deepseekDesc').textContent = deepseek.message || 'DeepSeek 视觉模型暂时不可用。';
      setOpen(byId('deepseekDetails'), true);
    }

    const restore = byId('deepseekRestore');
    if (restore) restore.hidden = deepseek.source !== 'file';

    const missing = [];
    if (!cookie.configured || cookie.valid === false) missing.push('学习通 Cookie');
    if (!inko.configured || !inko.valid) missing.push('Inko API key');
    if (!deepseek.configured || !deepseek.valid) missing.push('DeepSeek 视觉凭证');
    const complete = Boolean(state.setupComplete);
    const next = byId('setupNext');
    if (complete) {
      byId('setupFooterTitle').textContent = '全部设置完成';
      byId('setupFooterText').textContent = '可以开始下载课件，也可以先挑选报告手写字迹。';
      next.disabled = false;
    } else {
      byId('setupFooterTitle').textContent = '还需要完成设置';
      byId('setupFooterText').textContent = `缺少：${missing.join('、') || '部分配置'}。完成后即可继续。`;
      next.disabled = true;
    }
  }

  function updateSteps() {
    if (!ui.appState) return;
    document.querySelectorAll('.step').forEach((step) => {
      const active = step.dataset.tab === ui.tab;
      step.classList.toggle('active', active);
      if (active) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
      if (step.dataset.tab === 'setup') {
        step.classList.toggle('done', Boolean(ui.appState.setupComplete));
      }
    });
  }

  function renderFontCurrent() {
    const wrap = byId('fontCurrent');
    const state = ui.appState;
    if (!wrap || !state) return;
    const font = state.font;
    const style = findLoadedStyle(font);
    wrap.replaceChildren();
    const thumb = el('div', 'current-thumb');
    const url = previewUrl(style);
    if (url) {
      const image = new Image();
      image.alt = '';
      image.src = url;
      image.addEventListener('error', () => image.remove());
      thumb.append(image);
    } else {
      thumb.textContent = '字';
    }
    const info = el('div', 'current-info');
    info.append(el('strong', '', font.label || `No.${font.id}`));
    info.append(
      el(
        'span',
        '',
        `${modelLabel(font.model)}${font.kind === 'custom' ? ' · 专属字迹' : ' · 预设字迹'}`
      )
    );
    const tip = el(
      'div',
      'current-tip',
      font.model === 'lyric-1'
        ? '当前用于纯文字报告；公式会以普通文字表达。'
        : '当前用于含公式报告；公式会按行内 LaTeX 排版。'
    );
    wrap.append(thumb, info, tip);
  }

  function renderReportFont() {
    const state = ui.appState;
    const box = byId('reportFont');
    const note = byId('reportFontNote');
    if (!box || !state) return;
    const font = state.font;
    const style = findLoadedStyle(font);
    box.replaceChildren();
    const thumb = el('div', 'font-chip-thumb');
    const url = previewUrl(style);
    if (url) {
      const image = new Image();
      image.alt = '';
      image.src = url;
      image.addEventListener('error', () => image.remove());
      thumb.append(image);
    } else {
      thumb.textContent = '字';
    }
    const text = el('div', 'font-chip-text');
    text.append(el('strong', '', font.label || `No.${font.id}`));
    text.append(el('span', '', modelLabel(font.model)));
    box.append(thumb, text);
    note.textContent =
      font.model === 'lyric-1'
        ? '纯文字模式：AI 会避免 LaTeX 公式，使用普通文字书写公式。'
        : '含公式模式：AI 会使用 $...$ 形式的行内 LaTeX 书写公式。';
  }

  function renderState() {
    renderTopStatus();
    renderSetup();
    updateSteps();
    renderFontCurrent();
    renderReportFont();
  }

  async function refreshState() {
    const state = await api('/api/state');
    ui.appState = state;
    renderState();
    return state;
  }

  function setTab(tab) {
    if (!TAB_NAMES.includes(tab)) tab = 'setup';
    ui.tab = tab;
    document.querySelectorAll('.view').forEach((view) => {
      view.hidden = view.dataset.view !== tab;
    });
    updateSteps();
    try {
      history.replaceState(null, '', `#${tab}`);
    } catch {
      location.hash = tab;
    }
    if (tab === 'fonts') {
      if (!ui.fonts[ui.fontModel] && !ui.fontLoading[ui.fontModel]) {
        loadFonts(ui.fontModel);
      } else {
        renderFontGrid();
        renderFontCurrent();
      }
    } else if (tab === 'report') {
      loadSourceFiles({ silent: true });
      if (ui.reportJob) renderJob(ui.reportJob, { silent: true });
      renderReportFont();
    }
  }

  function saveCookie() {
    const input = byId('cookieInput');
    const value = input.value.trim();
    if (!value) {
      toast('请先粘贴学习通 Cookie', 'error');
      return;
    }
    const button = byId('cookieSave');
    setBusy(button, true, '验证中…');
    api('/api/chaoxing/cookie', { method: 'POST', body: { cookie: value } })
      .then((state) => {
        ui.appState = state;
        input.value = '';
        renderState();
        toast('学习通 Cookie 已验证并保存', 'success');
      })
      .catch((error) => {
        byId('cookieDesc').textContent = error.message;
        setBadge(byId('cookieStatus'), '验证失败', 'bad');
        setOpen(byId('cookieDetails'), true);
        toast(error.message, 'error');
      })
      .finally(() => setBusy(button, false));
  }

  function saveInkoKey() {
    const input = byId('inkoInput');
    const value = input.value.trim();
    if (!value) {
      toast('请填写 Inko API key', 'error');
      return;
    }
    const button = byId('inkoSave');
    setBusy(button, true, '验证中…');
    api('/api/inko/key', { method: 'POST', body: { key: value } })
      .then((state) => {
        ui.appState = state;
        input.value = '';
        ui.fonts = { 'logic-1': null, 'lyric-1': null };
        renderState();
        toast('Inko API key 已验证并保存', 'success');
      })
      .catch((error) => {
        byId('inkoDesc').textContent = error.message;
        setBadge(byId('inkoStatus'), '验证失败', 'bad');
        setOpen(byId('inkoDetails'), true);
        toast(error.message, 'error');
      })
      .finally(() => setBusy(button, false));
  }

  function saveDeepseekKey() {
    const input = byId('deepseekInput');
    const value = input.value.trim();
    if (!value) {
      toast('请填写 DeepSeek API key，或点击「恢复默认」', 'error');
      return;
    }
    const button = byId('deepseekSave');
    setBusy(button, true, '验证中…');
    api('/api/deepseek/key', { method: 'POST', body: { key: value } })
      .then((state) => {
        ui.appState = state;
        input.value = '';
        renderState();
        toast('DeepSeek key 已保存', 'success');
      })
      .catch((error) => {
        byId('deepseekDesc').textContent = error.message;
        setBadge(byId('deepseekStatus'), '验证失败', 'bad');
        setOpen(byId('deepseekDetails'), true);
        toast(error.message, 'error');
      })
      .finally(() => setBusy(button, false));
  }

  function restoreDeepseekKey() {
    const button = byId('deepseekRestore');
    setBusy(button, true, '恢复中…');
    api('/api/deepseek/key', { method: 'POST', body: { key: '' } })
      .then((state) => {
        ui.appState = state;
        renderState();
        toast('已恢复使用默认 DeepSeek 凭证', 'success');
      })
      .catch((error) => toast(error.message, 'error'))
      .finally(() => setBusy(button, false));
  }

  function setFontModel(model) {
    if (!['logic-1', 'lyric-1'].includes(model)) return;
    if (ui.fontModel === model) return;
    ui.fontModel = model;
    byId('fontSearch').value = '';
    updateFontTabs();
    if (ui.fonts[model]) {
      renderFontGrid();
      renderFontCurrent();
    } else {
      loadFonts(model);
    }
  }

  function updateFontTabs() {
    document.querySelectorAll('#fontTabs .segmented-btn').forEach((button) => {
      const active = button.dataset.model === ui.fontModel;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  async function loadFonts(model, query) {
    const search = query != null ? query : byId('fontSearch').value || '';
    const seq = ++ui.fontRequestSeq;
    ui.fontLoading[model] = true;
    const grid = byId('fontGrid');
    grid.replaceChildren(el('div', 'font-loading', '正在加载 Inko 字迹库…'));
    byId('fontEmpty').hidden = true;
    byId('fontMeta').textContent = '正在加载…';
    try {
      const refresh = ui.forceFontRefresh ? '&refresh=1' : '';
      const data = await api(
        `/api/fonts?model=${encodeURIComponent(model)}&q=${encodeURIComponent(search)}&limit=36${refresh}`
      );
      if (seq !== ui.fontRequestSeq) return;
      ui.forceFontRefresh = false;
      ui.fonts[model] = data;
      ui.fontLoading[model] = false;
      renderFontGrid();
      renderFontCurrent();
    } catch (error) {
      if (seq !== ui.fontRequestSeq) return;
      ui.forceFontRefresh = false;
      ui.fontLoading[model] = false;
      ui.fonts[model] = { model, styles: [], total: 0, error: error.message };
      renderFontGrid();
      renderFontCurrent();
    }
  }

  function refreshFonts() {
    ui.forceFontRefresh = true;
    loadFonts(ui.fontModel, byId('fontSearch').value || '');
  }

  function renderFontGrid() {
    const model = ui.fontModel;
    const data = ui.fonts[model];
    const grid = byId('fontGrid');
    const empty = byId('fontEmpty');
    const meta = byId('fontMeta');
    if (!data) return;
    grid.replaceChildren();
    if (data.error) {
      empty.hidden = true;
      meta.textContent = '';
      const error = el('div', 'font-loading');
      error.append(el('div', '', `无法加载字迹：${data.error}`));
      const button = el('button', 'btn tiny ghost', '去配置 Inko API key');
      button.type = 'button';
      button.style.marginTop = '10px';
      button.addEventListener('click', () => setTab('setup'));
      error.append(button);
      grid.append(error);
      return;
    }
    const query = byId('fontSearch').value.trim();
    meta.textContent = query
      ? `搜索“${query}”：共 ${data.total} 个匹配，显示 ${data.styles.length} 个。`
      : `共 ${data.total} 个字迹，显示 ${data.styles.length} 个。输入编号可以定位更靠后的字迹。`;
    empty.hidden = data.styles.length > 0;
    if (!data.styles.length) {
      empty.textContent = query ? '没有找到匹配的字迹，换个编号试试。' : '当前没有可用字迹。';
    }
    const current = ui.appState?.font;
    for (const style of data.styles) {
      const card = el('button', 'font-card');
      card.type = 'button';
      card.title = `字迹 ${style.id}`;
      card.classList.toggle(
        'selected',
        Boolean(current && current.id === style.id && current.model === model)
      );
      const preview = el('div', 'font-preview');
      const url = previewUrl(style);
      if (url) {
        const image = new Image();
        image.loading = 'lazy';
        image.alt = '';
        image.src = url;
        image.addEventListener('error', () => {
          image.remove();
          preview.textContent = '字';
        });
        preview.append(image);
      } else {
        preview.textContent = '字';
      }
      const body = el('div', 'font-card-body');
      body.append(el('span', 'font-card-name', style.label || `No.${style.id}`));
      const badges = el('div', 'font-badges');
      if (style.default) badges.append(el('span', 'tiny-badge accent', '常用'));
      if (style.favorite) badges.append(el('span', 'tiny-badge', '收藏'));
      if (style.kind === 'custom') badges.append(el('span', 'tiny-badge personal', '专属字迹'));
      if (style.facets?.neat != null) {
        badges.append(el('span', 'tiny-badge', `工整 ${Math.round(Number(style.facets.neat))}`));
      }
      body.append(badges);
      card.append(preview, body);
      card.addEventListener('click', () => selectFont(style, model));
      grid.append(card);
    }
  }

  function selectFont(style, model) {
    if (ui.fontSaving) return;
    ui.fontSaving = true;
    const current = ui.appState?.font;
    if (current && current.id === style.id && current.model === model) {
      ui.fontSaving = false;
      return;
    }
    api('/api/settings/font', {
      method: 'POST',
      body: {
        id: style.id,
        label: style.label,
        model,
        kind: style.kind,
      },
    })
      .then((result) => {
        ui.appState.font = result.font;
        renderState();
        renderFontGrid();
        toast(`已选用 ${style.label || `No.${style.id}`}`, 'success');
      })
      .catch((error) => toast(error.message, 'error'))
      .finally(() => {
        ui.fontSaving = false;
      });
  }

  function updateSelectedCount() {
    const inputs = Array.from(document.querySelectorAll('#inspectResults input[type="checkbox"]'));
    const checked = inputs.filter((input) => input.checked);
    byId('selectedCount').textContent = `已选 ${checked.length} 个文件`;
  }

  async function inspectLinks() {
    if (ui.inspecting) return;
    const urls = byId('chapterUrls')
      .value.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!urls.length) {
      toast('请先粘贴至少一个学习通章节链接', 'error');
      return;
    }
    const button = byId('inspectBtn');
    ui.inspecting = true;
    setBusy(button, true, '读取中…');
    try {
      const data = await api('/api/chaoxing/inspect', { method: 'POST', body: { urls } });
      ui.inspectResults = data.results || [];
      renderInspectResults();
      toast(`已读取 ${ui.inspectResults.length} 个章节`, 'success');
    } catch (error) {
      toast(error.message, 'error');
      if (error.code === 'COOKIE_EXPIRED' || error.code === 'COOKIE_MISSING') {
        setTab('setup');
      }
    } finally {
      ui.inspecting = false;
      setBusy(button, false);
    }
  }

  function renderInspectResults() {
    const results = ui.inspectResults;
    const wrap = byId('inspectWrap');
    const list = byId('inspectResults');
    list.replaceChildren();
    byId('downloadResult').replaceChildren();
    byId('downloadNext').hidden = true;
    byId('downloadStatus').textContent = '选择文件后点击下载。';
    if (!results.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    for (const result of results) {
      const card = el('article', 'chapter-card card');
      const head = el('div', 'chapter-head');
      const titleWrap = el('div');
      titleWrap.append(el('h3', '', result.title || '未命名章节'));
      titleWrap.append(el('p', 'chapter-url', result.url));
      head.append(titleWrap);
      if (result.error) {
        head.append(el('span', 'badge bad', '读取失败'));
        card.append(head);
        card.append(el('p', 'chapter-error', result.error));
      } else {
        const docs = result.documents || [];
        head.append(el('span', 'badge ' + (result.blocked ? 'warn' : 'neutral'), result.blocked ? '未开放' : `${docs.length} 个文档`));
        card.append(head);
        if (result.blocked) {
          card.append(el('p', 'chapter-error', '该章节尚未开放。'));
        } else if (!docs.length) {
          card.append(el('p', 'chapter-error', '这个章节里没有发现可下载的文档。'));
        } else {
          const docWrap = el('div', 'chapter-docs');
          for (const doc of docs) {
            const row = el('label', 'doc-row');
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.dataset.sourceUrl = result.url;
            checkbox.dataset.objectid = doc.objectid;
            checkbox.dataset.ext = doc.extension;
            checkbox.checked = ['ppt', 'pptx', 'pdf'].includes(doc.extension);
            checkbox.addEventListener('change', updateSelectedCount);
            const badge = el('span', `ext-badge ext-${doc.extension}`, doc.extension);
            const name = el('span', 'doc-name', doc.name || doc.objectid);
            row.append(checkbox, badge, name);
            docWrap.append(row);
          }
          card.append(docWrap);
        }
      }
      list.append(card);
    }
    updateSelectedCount();
  }

  function selectDocs(kind) {
    document.querySelectorAll('#inspectResults input[type="checkbox"]').forEach((input) => {
      if (kind === 'all') input.checked = true;
      else if (kind === 'none') input.checked = false;
      else if (kind === 'ppt') input.checked = ['ppt', 'pptx'].includes(input.dataset.ext);
      else if (kind === 'pdf') input.checked = input.dataset.ext === 'pdf';
    });
    updateSelectedCount();
  }

  async function downloadSelected() {
    if (ui.downloading) return;
    const inputs = Array.from(document.querySelectorAll('#inspectResults input[type="checkbox"]:checked'));
    if (!inputs.length) {
      toast('请先勾选要下载的文件', 'error');
      return;
    }
    const urls = [...new Set(inputs.map((input) => input.dataset.sourceUrl))];
    const objectids = [...new Set(inputs.map((input) => input.dataset.objectid))];
    const button = byId('downloadBtn');
    ui.downloading = true;
    setBusy(button, true, '下载中…');
    byId('downloadStatus').textContent = '正在从学习通下载所选文件，请稍候…';
    byId('downloadNext').hidden = true;
    try {
      const result = await api('/api/chaoxing/download', {
        method: 'POST',
        body: { urls, objectids },
      });
      const summary = result.summary || result;
      renderDownloadSummary(summary);
      const candidates = [...(summary.downloaded || []), ...(summary.skipped || [])];
      const preferred = candidates.find((item) => /\.(pdf|pptx)$/i.test(item.file || ''));
      if (preferred) {
        ui.pendingSource = `example/${preferred.file}`;
        await loadSourceFiles({ silent: true });
        byId('downloadNext').hidden = false;
      }
      const count = (summary.downloaded || []).length;
      const skipped = (summary.skipped || []).length;
      const failed = (summary.failed || []).length;
      byId('downloadStatus').textContent =
        count > 0
          ? `已下载 ${count} 个文件到 example/；跳过 ${skipped} 个，失败 ${failed} 项。`
          : skipped > 0
            ? `没有新下载；${skipped} 个同名文件已存在。`
            : '没有文件被下载。';
      toast(count > 0 ? `已下载 ${count} 个文件` : '下载完成', count > 0 ? 'success' : '');
    } catch (error) {
      byId('downloadStatus').textContent = error.message;
      toast(error.message, 'error');
      if (error.code === 'COOKIE_EXPIRED' || error.code === 'COOKIE_MISSING') setTab('setup');
    } finally {
      ui.downloading = false;
      setBusy(button, false);
    }
  }

  function renderDownloadSummary(summary) {
    const box = byId('downloadResult');
    box.replaceChildren();
    const blocks = [];
    if ((summary.downloaded || []).length) {
      blocks.push({ title: '已下载', rows: summary.downloaded.map((item) => `${item.file}${item.bytes ? `（${formatBytes(item.bytes)}）` : ''}`), kind: '' });
    }
    if ((summary.skipped || []).length) {
      blocks.push({ title: '已跳过（同名文件已存在）', rows: summary.skipped.map((item) => item.file || ''), kind: 'skipped' });
    }
    if ((summary.failed || []).length) {
      blocks.push({ title: '失败', rows: summary.failed.map((item) => item.error || item.file || '下载失败'), kind: 'failed' });
    }
    if (!blocks.length) {
      box.append(el('div', 'result-list', '没有可显示的结果。'));
      return;
    }
    for (const block of blocks) {
      const card = el('div', 'result-list');
      card.append(el('h3', '', block.title));
      const list = el('ul');
      for (const row of block.rows) list.append(el('li', '', row));
      card.append(list);
      box.append(card);
    }
  }

  async function loadSourceFiles(options = {}) {
    const select = byId('sourceSelect');
    if (!select) return;
    const currentValue = select.value;
    try {
      const data = await api('/api/files');
      ui.sourceFiles = data.files || [];
      select.replaceChildren();
      const supported = ui.sourceFiles.filter((file) => file.supported);
      const optionNodes = [];
      if (!supported.length) {
        const placeholder = el('option', '', '还没有可用的 PDF / PPTX 课件');
        placeholder.value = '';
        optionNodes.push(placeholder);
      } else {
        for (const file of ui.sourceFiles) {
          const option = el(
            'option',
            '',
            `${file.path.startsWith('report/inputs/') ? 'inputs' : 'example'} · ${file.name} · ${file.ext.toUpperCase()}${file.supported ? '' : ' · 旧版 PPT 不支持'}`
          );
          option.value = file.path;
          option.disabled = !file.supported;
          optionNodes.push(option);
        }
      }
      select.append(...optionNodes);
      const wanted = ui.pendingSource || currentValue;
      const match = supported.find((file) => file.path === wanted);
      const largest = supported
        .slice()
        .sort((a, b) => (Number(b.bytes) || 0) - (Number(a.bytes) || 0))[0];
      if (match) select.value = match.path;
      else if (largest) select.value = largest.path;
      byId('sourceHint').textContent = supported.length
        ? '从下载结果中选择一节实验课件；PPTX 会读取逐页文字和内嵌图片。'
        : '还没有可用课件。请先到「下载课件」下载 PDF / PPTX。';
    } catch (error) {
      if (!options?.silent) toast(error.message, 'error');
      select.replaceChildren(el('option', '', '读取课件列表失败'));
    }
  }

  function loadBitmap(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('无法读取图片'));
      };
      image.src = url;
    });
  }

  async function fileToCompressedDataUrl(file) {
    if (!file.type || !file.type.startsWith('image/')) throw new Error('不是图片');
    let source;
    if (typeof createImageBitmap === 'function') {
      try {
        source = await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        try {
          source = await createImageBitmap(file);
        } catch {
          source = await loadBitmap(file);
        }
      }
    } else {
      source = await loadBitmap(file);
    }
    const width = source.width || source.naturalWidth;
    const height = source.height || source.naturalHeight;
    const max = 1800;
    const scale = Math.min(1, max / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    if (source.close) source.close();
    return canvas.toDataURL('image/jpeg', 0.9);
  }

  async function handleDataImages(files) {
    const selected = Array.from(files || []);
    const remaining = 8 - ui.dataImages.length;
    if (remaining <= 0) {
      toast('最多上传 8 张手写数据图', 'error');
      byId('dataImageInput').value = '';
      return;
    }
    const accepted = selected.slice(0, remaining);
    if (selected.length > remaining) toast(`一次最多 8 张，已保留前 ${remaining} 张`, '');
    for (const file of accepted) {
      try {
        const dataUrl = await fileToCompressedDataUrl(file);
        ui.dataImages.push({ name: file.name, dataUrl });
      } catch (error) {
        toast(`${file.name} 无法读取：${error.message}`, 'error');
      }
    }
    byId('dataImageInput').value = '';
    renderDataImagePreviews();
  }

  function renderDataImagePreviews() {
    const wrap = byId('dataImagePreviews');
    wrap.replaceChildren();
    ui.dataImages.forEach((image, index) => {
      const card = el('div', 'image-preview');
      const img = new Image();
      img.alt = image.name || `data-${index + 1}`;
      img.src = image.dataUrl;
      const remove = el('button', 'image-remove', '×');
      remove.type = 'button';
      remove.title = '移除';
      remove.addEventListener('click', () => {
        ui.dataImages.splice(index, 1);
        renderDataImagePreviews();
      });
      const label = el('div', 'image-label', image.name || `第 ${index + 1} 张`);
      card.append(img, remove, label);
      wrap.append(card);
    });
  }

  function jobFileUrl(jobId, name) {
    return `/api/report/file?id=${encodeURIComponent(jobId)}&name=${encodeURIComponent(name)}`;
  }

  function renderJob(job, { silent = false } = {}) {
    if (!job) return;
    ui.reportJob = job;
    const active = job.status === 'queued' || job.status === 'running';
    const progress = byId('reportProgress');
    const result = byId('reportResult');
    const errorBox = byId('reportError');
    const start = byId('reportStartBtn');
    if (active) {
      progress.hidden = false;
      result.hidden = true;
      errorBox.hidden = true;
      start.disabled = true;
      byId('reportProgressBar').style.width = `${Math.max(0, Math.min(100, Number(job.progress) || 0))}%`;
      byId('reportPercent').textContent = `${Math.round(Number(job.progress) || 0)}%`;
      byId('reportStage').textContent = job.stage || '准备中';
      byId('reportMessage').textContent = job.message || '';
    } else if (job.status === 'succeeded') {
      byId('reportProgressBar').style.width = '100%';
      byId('reportPercent').textContent = '100%';
      byId('reportStage').textContent = '完成';
      byId('reportMessage').textContent = job.message || '';
      start.disabled = false;
      progress.hidden = true;
      result.hidden = false;
      errorBox.hidden = true;
      byId('reportResultMeta').textContent = `${job.pageCount || job.pages.length} 页 · ${job.font.label} · ${job.sourceName}`;
      byId('reportPdfLink').href = jobFileUrl(job.id, 'report.pdf');
      const pages = byId('reportPages');
      pages.replaceChildren();
      for (const name of job.pages || []) {
        const image = new Image();
        image.alt = name;
        image.loading = 'lazy';
        image.src = jobFileUrl(job.id, name);
        pages.append(image);
      }
      const draft = byId('reportDraft');
      draft.textContent = job.draft || '';
      if (job.draft) {
        byId('reportDraftDetails').hidden = false;
      }
      if (!silent) toast('手写报告已生成', 'success');
    } else if (job.status === 'failed') {
      progress.hidden = true;
      result.hidden = true;
      errorBox.hidden = false;
      errorBox.textContent = job.error || job.message || '生成失败';
      start.disabled = false;
      if (!silent) toast(job.error || '生成失败', 'error');
    }
  }

  async function startReport() {
    if (ui.reportStarting) return;
    const source = byId('sourceSelect').value;
    if (!source) {
      toast('请先选择课件文件', 'error');
      return;
    }
    if (!ui.dataImages.length) {
      toast('请先上传手写实验数据图', 'error');
      return;
    }
    const button = byId('reportStartBtn');
    ui.reportStarting = true;
    setBusy(button, true, '提交中…');
    byId('reportError').hidden = true;
    byId('reportResult').hidden = true;
    byId('reportProgress').hidden = false;
    byId('reportProgressBar').style.width = '0%';
    byId('reportPercent').textContent = '0%';
    byId('reportStage').textContent = '准备中';
    byId('reportMessage').textContent = '正在提交材料…';
    try {
      const started = await api('/api/report/start', {
        method: 'POST',
        body: { source, dataImages: ui.dataImages },
      });
      ui.reportJobId = started.id;
      ui.reportJob = started.job;
      saveReportJobId(started.id);
      renderJob(started.job, { silent: true });
      startReportPolling();
    } catch (error) {
      byId('reportError').hidden = false;
      byId('reportError').textContent = error.message;
      byId('reportProgress').hidden = true;
      toast(error.message, 'error');
      if (error.code === 'INKO_KEY_MISSING' || error.code === 'DEEPSEEK_KEY_MISSING') setTab('setup');
    } finally {
      ui.reportStarting = false;
      setBusy(button, false);
      if (
        ui.reportJob &&
        (ui.reportJob.status === 'queued' || ui.reportJob.status === 'running')
      ) {
        button.disabled = true;
      }
    }
  }

  function startReportPolling() {
    clearTimeout(ui.reportTimer);
    const poll = async () => {
      if (!ui.reportJobId) return;
      try {
        const data = await api(`/api/report/status?id=${encodeURIComponent(ui.reportJobId)}`);
        const job = data.job;
        renderJob(job, { silent: false });
        if (job.status === 'queued' || job.status === 'running') {
          ui.reportTimer = setTimeout(poll, 2000);
        } else if (job.status === 'failed') {
          clearReportJobId();
        }
      } catch (error) {
        if (error.code === 'JOB_NOT_FOUND') {
          clearReportJobId();
        } else {
          toast(`读取生成状态失败：${error.message}`, 'error');
          ui.reportTimer = setTimeout(poll, 4000);
        }
      }
    };
    ui.reportTimer = setTimeout(poll, 600);
  }

  function saveReportJobId(id) {
    try {
      localStorage.setItem('studio.reportJob', id);
    } catch {
      /* ignore */
    }
  }

  function clearReportJobId() {
    ui.reportJobId = null;
    clearTimeout(ui.reportTimer);
    ui.reportTimer = null;
    try {
      localStorage.removeItem('studio.reportJob');
    } catch {
      /* ignore */
    }
    byId('reportProgress').hidden = true;
  }

  async function resumeSavedJob(options = {}) {
    let id = null;
    try {
      id = localStorage.getItem('studio.reportJob');
    } catch {
      id = null;
    }
    if (!id) return;
    try {
      const data = await api(`/api/report/status?id=${encodeURIComponent(id)}`);
      const job = data.job;
      ui.reportJobId = id;
      ui.reportJob = job;
      renderJob(job, { silent: true });
      if (job.status === 'queued' || job.status === 'running') {
        if (!options.keepTab) setTab('report');
        startReportPolling();
      } else if (job.status === 'failed') {
        clearReportJobId();
      }
    } catch {
      clearReportJobId();
    }
  }

  function renderBootError(error) {
    const boot = byId('boot');
    boot.replaceChildren(
      el('div', 'boot-mark', '写'),
      el('p', '', `加载失败：${error.message}`),
      el('p', '', '请确认本地服务仍在运行，然后刷新页面。')
    );
  }

  function bindEvents() {
    document.querySelectorAll('.step').forEach((step) => {
      step.addEventListener('click', () => setTab(step.dataset.tab));
    });
    byId('cookieSave').addEventListener('click', saveCookie);
    byId('inkoSave').addEventListener('click', saveInkoKey);
    byId('deepseekSave').addEventListener('click', saveDeepseekKey);
    byId('deepseekRestore').addEventListener('click', restoreDeepseekKey);
    byId('setupNext').addEventListener('click', () => setTab('fonts'));

    byId('fontTabs').addEventListener('click', (event) => {
      const button = event.target.closest('[data-model]');
      if (button) setFontModel(button.dataset.model);
    });
    byId('fontRefresh').addEventListener('click', refreshFonts);
    byId('fontSearch').addEventListener('input', () => {
      clearTimeout(ui.fontSearchTimer);
      ui.fontSearchTimer = setTimeout(() => loadFonts(ui.fontModel, byId('fontSearch').value), 320);
    });

    byId('inspectBtn').addEventListener('click', inspectLinks);
    byId('downloadBtn').addEventListener('click', downloadSelected);
    byId('downloadNext').addEventListener('click', () => setTab('report'));
    document.querySelectorAll('[data-select]').forEach((button) => {
      button.addEventListener('click', () => selectDocs(button.dataset.select));
    });

    byId('sourceSelect').addEventListener('change', () => {
      ui.pendingSource = byId('sourceSelect').value;
    });
    byId('refreshFiles').addEventListener('click', () => loadSourceFiles());
    byId('dataImageInput').addEventListener('change', (event) => {
      handleDataImages(event.target.files);
    });
    byId('reportStartBtn').addEventListener('click', startReport);
  }

  async function init() {
    bindEvents();
    try {
      const state = await refreshState();
      byId('boot').hidden = true;
      byId('app').hidden = false;
      ui.fontModel = state.font?.model || 'logic-1';
      updateFontTabs();
      const hash = location.hash.replace(/^#/, '');
      let initialTab = 'download';
      if (TAB_NAMES.includes(hash)) initialTab = hash;
      else if (!state.setupComplete) initialTab = 'setup';
      setTab(initialTab);
      resumeSavedJob({ keepTab: Boolean(hash) });
    } catch (error) {
      renderBootError(error);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
