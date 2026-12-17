#!/usr/bin/env node
'use strict';

/**
 * Download an already-submitted Inko job when it finishes.
 * Usage: node inko_wait_download.js <job-id> <out-dir>
 *
 * The Inko Python CLI's urllib occasionally gets SSL EOF on this machine, so
 * this small Node client uses fetch + retry for polling and downloads.
 */
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

const jobId = process.argv[2];
const outDir = path.resolve(process.argv[3] || '.');
if (!jobId) {
  console.error('usage: node inko_wait_download.js <job-id> <out-dir>');
  process.exit(2);
}

const key = fs.readFileSync(path.join(__dirname, '..', '..', '.inko', 'key'), 'utf8').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchWithRetry(url, options = {}, tries = 12) {
  let lastError;
  for (let i = 0; i < tries; i += 1) {
    try {
      const response = await fetch(url, options);
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`HTTP ${response.status}`);
      } else {
        return response;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(Math.min(1000 * (i + 1), 5000));
  }
  throw lastError || new Error(`failed: ${url}`);
}

async function getJob() {
  const r = await fetchWithRetry(`https://api.inkotype.com/v1/generations/${jobId}`, {
    headers: { Authorization: `Bearer ${key}`, Connection: 'close' },
  });
  if (!r.ok) throw new Error(`job HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

function filenameForPage(page) {
  return `page-${Number(page.index) + 1}.png`;
}

async function main() {
  let lastStatus = '';
  const deadline = Date.now() + 3 * 60 * 60 * 1000;
  for (;;) {
    let job;
    try {
      job = await getJob();
    } catch (error) {
      console.log(`[${new Date().toISOString()}] poll error: ${error.message}`);
      await sleep(15000);
      continue;
    }
    const status = `${job.status}${job.queue_position ? ` (queue ${job.queue_position})` : ''}`;
    if (status !== lastStatus) {
      console.log(`[${new Date().toISOString()}] ${status}`);
      lastStatus = status;
    }
    if (job.status === 'succeeded') {
      await fsp.mkdir(outDir, { recursive: true });
      await fsp.writeFile(path.join(outDir, 'job.json'), JSON.stringify(job, null, 2), 'utf8');
      const files = job.files || {};
      for (const page of files.pages || []) {
        for (const kind of ['png', 'webp']) {
          if (!page[kind]) continue;
          const response = await fetchWithRetry(page[kind]);
          if (!response.ok) throw new Error(`download ${kind} HTTP ${response.status}`);
          const buffer = Buffer.from(await response.arrayBuffer());
          const name = kind === 'png' ? filenameForPage(page) : `page-${Number(page.index) + 1}.webp`;
          await fsp.writeFile(path.join(outDir, name), buffer);
          console.log('saved', name, buffer.length);
        }
      }
      if (files.pdf) {
        const response = await fetchWithRetry(files.pdf);
        if (!response.ok) throw new Error(`download pdf HTTP ${response.status}`);
        await fsp.writeFile(path.join(outDir, 'inko.pdf'), Buffer.from(await response.arrayBuffer()));
        console.log('saved inko.pdf');
      }
      if (files.scene) {
        const response = await fetchWithRetry(files.scene);
        if (!response.ok) throw new Error(`download scene HTTP ${response.status}`);
        await fsp.writeFile(path.join(outDir, 'scene.zip'), Buffer.from(await response.arrayBuffer()));
        console.log('saved scene.zip');
      }
      console.log('done', job.id);
      return;
    }
    if (job.status === 'failed' || job.status === 'canceled') {
      throw new Error(`job ${job.status}: ${job.error ? JSON.stringify(job.error) : 'no error info'}`);
    }
    if (Date.now() > deadline) throw new Error('timeout waiting for Inko job');
    await sleep(15000);
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
