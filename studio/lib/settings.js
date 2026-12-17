'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const DIR = path.join(ROOT, '.studio');
const FILE = path.join(DIR, 'settings.json');
const DEFAULT_FONT = {
  id: '374',
  label: 'No.374',
  model: 'logic-1',
  kind: 'preset',
};

function defaults() {
  return {
    font: { ...DEFAULT_FONT },
  };
}

function readSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return {
      ...defaults(),
      ...parsed,
      font: { ...DEFAULT_FONT, ...(parsed.font || {}) },
    };
  } catch {
    return defaults();
  }
}

function writeSettings(settings) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(settings, null, 2), 'utf8');
  return settings;
}

function saveFont(font) {
  const settings = readSettings();
  settings.font = {
    id: String(font.id),
    label: font.label || `No.${font.id}`,
    model: font.model === 'lyric-1' ? 'lyric-1' : 'logic-1',
    kind: font.kind === 'custom' ? 'custom' : 'preset',
  };
  return writeSettings(settings);
}

module.exports = {
  DIR,
  FILE,
  DEFAULT_FONT,
  readSettings,
  writeSettings,
  saveFont,
};
