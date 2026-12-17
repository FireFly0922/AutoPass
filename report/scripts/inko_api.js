#!/usr/bin/env node
'use strict';

/**
 * Small Node client for the parts of the Inko API we need.  Used because
 * Python's urllib intermittently gets TLS EOF on this machine.
 *
 *   node inko_api.js layout <body.json> <out-plan.json>
 *   node inko_api.js submit <body.json> <idempotency-key> <out-job.json>
 *   node inko_api.js quote  <text-file>
 */
const fs = require('node:fs');
const path = require('node:path');

const KEY = fs.readFileSync(path.join(__dirname, '..', '..', '.inko', 'key'), 'utf8').trim();
const API = 'https://api.inkotype.com/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, endpoint, body, headers = {}, tries = 20) {
  let lastError;
  for (let i = 0; i < tries; i += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45000);
      const options = {
        method,
        headers: {
          Authorization: `Bearer ${KEY}`,
          Connection: 'close',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      };
      const response = await fetch(API + endpoint, options);
      clearTimeout(timer);
      const text = await response.text();
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
      } else if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${text.slice(0, 500)}`);
      } else {
        return JSON.parse(text);
      }
    } catch (error) {
      lastError = error;
      if (/^HTTP 4\d\d:/.test(error.message || '') && !/^HTTP 429/.test(error.message || '')) throw error;
    }
    console.log(`[${new Date().toISOString()}] retry ${method} ${endpoint}: ${lastError && lastError.message}`);
    await sleep(Math.min(1000 * (i + 1), 8000));
  }
  throw lastError || new Error('Inko API request failed');
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'layout') {
    const body = JSON.parse(fs.readFileSync(args[0], 'utf8'));
    const result = await api('POST', '/layout', { model: body.model, layout: body.layout });
    if (args[1]) fs.writeFileSync(args[1], JSON.stringify(result, null, 2), 'utf8');
    console.log(JSON.stringify({
      pages: result.pages,
      chars: result.chars,
      formulas: result.formulas,
      unplaced: result.unplaced,
      warnings: (result.warnings || []).length,
      price: result.price,
    }, null, 2));
  } else if (command === 'submit') {
    const body = JSON.parse(fs.readFileSync(args[0], 'utf8'));
    const idem = args[1];
    const job = await api('POST', '/generations', body, { 'Idempotency-Key': idem });
    if (args[2]) fs.writeFileSync(args[2], JSON.stringify(job, null, 2), 'utf8');
    console.log(JSON.stringify({
      submitted: true,
      job_id: job.id,
      status: job.status,
      queue_position: job.queue_position,
      style: job.style,
      cost_cents: job.cost_cents,
    }, null, 2));
  } else if (command === 'quote') {
    const text = fs.readFileSync(args[0], 'utf8');
    const result = await api('POST', '/quote', { text, model: 'logic-1' });
    console.log(JSON.stringify({
      ok: result.ok,
      chars: result.chars,
      formulas: result.formulas,
      price: result.price,
      errors: result.errors,
      warnings: (result.warnings || []).length,
    }, null, 2));
  } else if (command === 'rewrite') {
    const jobId = args[0];
    const job = await api('POST', `/generations/${jobId}/rewrite`, null, {
      'Idempotency-Key': `rewrite-${jobId}`,
    });
    if (args[1]) fs.writeFileSync(args[1], JSON.stringify(job, null, 2), 'utf8');
    console.log(JSON.stringify({
      rewrite_of: jobId,
      job_id: job.id,
      status: job.status,
      queue_position: job.queue_position,
    }, null, 2));
  } else {
    console.error('usage: layout <body.json> <plan.json> | submit <body.json> <idempotency-key> <job.json> | quote <file> | rewrite <jobId> <out-job.json>');
    process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
