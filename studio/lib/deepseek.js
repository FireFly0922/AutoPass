'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const API_BASE = 'https://api.deepseek.com';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let modelCache = null;

function clearCache() {
  modelCache = null;
}

function readDshKey() {
  const file = path.join(os.homedir(), '.dsh', '.credentials.yaml');
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const match = text.match(/^\s*DEEPSEEK_API_KEY:\s*['"]?([^\s'"#]+)['"]?\s*$/m);
  return match ? match[1].trim() : null;
}

function resolveKey() {
  const localFile = path.join(ROOT, '.studio', 'deepseek.key');
  if (fs.existsSync(localFile)) {
    const key = fs.readFileSync(localFile, 'utf8').trim();
    if (key) return { key, source: 'file' };
  }
  if (process.env.DEEPSEEK_API_KEY) {
    return { key: process.env.DEEPSEEK_API_KEY.trim(), source: 'env' };
  }
  const dshKey = readDshKey();
  if (dshKey) return { key: dshKey, source: 'dsh' };
  const error = new Error('尚未配置 DeepSeek API key');
  error.code = 'DEEPSEEK_KEY_MISSING';
  throw error;
}

function requireKey() {
  return resolveKey().key;
}

async function fetchJson(url, options = {}, tries = 6, timeoutMs = 60000) {
  let lastError;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      const text = await response.text();
      if (response.ok) return text ? JSON.parse(text) : null;
      lastError = new Error(`DeepSeek API HTTP ${response.status}: ${text.slice(0, 500)}`);
      lastError.status = response.status;
      if (response.status < 500 && response.status !== 429) throw lastError;
    } catch (error) {
      lastError = error;
      if (error.status && error.status < 500 && error.status !== 429) throw error;
    } finally {
      clearTimeout(timer);
    }
    await sleep(Math.min(1000 * (attempt + 1), 5000));
  }
  throw lastError || new Error('DeepSeek API 请求失败');
}

async function listModels(explicitKey) {
  const key = explicitKey || requireKey();
  const response = await fetchJson(`${API_BASE}/models`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  return Array.isArray(response?.data) ? response.data : [];
}

async function detectModel(explicitKey) {
  const key = explicitKey || requireKey();
  const info = resolveKeyForInfo(explicitKey);
  if (!explicitKey && modelCache && modelCache.key === key) return modelCache;
  const models = await listModels(key);
  const vision = models.filter((model) => {
    const modalities = model.input_modalities || [];
    return modalities.includes('image');
  });
  const preferred = vision.find((model) => model.id === 'deepseek-flash') || vision[0] || models[0];
  if (!preferred) throw new Error('DeepSeek 模型列表为空');
  const result = {
    key,
    source: info.source,
    models,
    model: preferred.id,
    hasVision: Boolean(vision.length),
    modelInfo: preferred,
  };
  if (!explicitKey) modelCache = result;
  return result;
}

function resolveKeyForInfo(explicitKey) {
  if (explicitKey) return { key: explicitKey, source: 'explicit' };
  return resolveKey();
}

async function chat({ system, content, model, maxTokens = 8000 }) {
  const info = await detectModel();
  const selectedModel = model || info.model;
  if (!info.hasVision) {
    const error = new Error('当前 DeepSeek 凭证没有可用的图像输入模型');
    error.code = 'DEEPSEEK_NO_VISION';
    throw error;
  }
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content });
  const payload = {
    model: selectedModel,
    messages,
    max_tokens: maxTokens,
    stream: false,
  };
  const response = await fetchJson(
    `${API_BASE}/chat/completions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${info.key}`,
        'Content-Type': 'application/json',
        Connection: 'close',
      },
      body: JSON.stringify(payload),
    },
    3,
    300000
  );
  const message = response?.choices?.[0]?.message;
  if (!message || typeof message.content !== 'string') {
    throw new Error('DeepSeek 未返回有效的报告内容');
  }
  return {
    content: message.content,
    usage: response.usage,
    model: response.model || selectedModel,
    finishReason: response?.choices?.[0]?.finish_reason || null,
  };
}

module.exports = {
  resolveKey,
  requireKey,
  listModels,
  detectModel,
  chat,
  clearCache,
};
