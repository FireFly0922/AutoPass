'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const downloader = require('../chaoxing-download.js');
const lib = require('../lib.js');

test('parseCardsHtml: 解析 PDF/PPT iframe 并去重', () => {
  const html = `
    <html><head><title>章节</title></head><body>
      <iframe class="ans-attach-online insertdoc-online-pdf"
        objectid="obj-pdf"
        data='{"objectid":"obj-pdf","name":"讲义.pdf","type":".pdf"}'></iframe>
      <iframe class="ans-attach-online insertdoc-online-ppt"
        data="{&quot;objectid&quot;:&quot;obj-ppt&quot;,&quot;name&quot;:&quot;第一章 &amp; 绪论.pptx&quot;,&quot;type&quot;:&quot;.pptx&quot;}"></iframe>
      <iframe class="ans-attach-online insertdoc-online-pdf"
        data='{"objectid":"obj-pdf","name":"讲义.pdf","type":".pdf"}'></iframe>
      <iframe class="video" data='{"objectid":"video-1","name":"视频.mp4","type":".mp4"}'></iframe>
    </body></html>`;
  const result = downloader.parseCardsHtml(html);
  assert.equal(result.attachments.length, 2);
  const ppt = result.attachments.find((item) => item.objectid === 'obj-ppt');
  assert.equal(ppt.name, '第一章 & 绪论.pptx');
  assert.equal(ppt.extension, 'pptx');
});

test('parseCardsHtml: 解析 mArg 附件', () => {
  const mArg = {
    defaults: { title: '第一章 绪论' },
    attachments: [
      {
        type: 'document',
        property: { objectid: 'obj-1', name: '第一章.pptx', type: '.pptx' },
      },
      {
        type: 'document',
        property: { objectid: 'obj-2', name: '讲义.pdf', type: '.pdf' },
      },
      {
        type: 'video',
        objectId: 'video-obj',
        property: { name: '视频.mp4' },
      },
    ],
  };
  const html = `<html><script>var mArg=${JSON.stringify(mArg)};</script></html>`;
  const result = downloader.parseCardsHtml(html);
  assert.equal(result.hasMArg, true);
  assert.equal(result.title, '第一章 绪论');
  const ids = result.attachments.map((item) => item.objectid).sort();
  assert.deepEqual(ids, ['obj-1', 'obj-2', 'video-obj']);
  const ppt = result.attachments.find((item) => item.objectid === 'obj-1');
  assert.equal(ppt.extension, 'pptx');
  assert.equal(ppt.source, 'mArg');
  const video = result.attachments.find((item) => item.objectid === 'video-obj');
  assert.equal(video.extension, 'mp4');
});

test('parseCardsHtml: iframe 与 mArg 同一 objectid 合并', () => {
  const mArg = { attachments: [{ property: { objectid: 'same', name: '课件.pdf', type: '.pdf' } }] };
  const html = `
    <iframe class="insertdoc-online-pdf" objectid="same" data='{"objectid":"same","name":"课件.pdf","type":".pdf"}'></iframe>
    <script>mArg = ${JSON.stringify(mArg)};</script>`;
  const result = downloader.parseCardsHtml(html);
  assert.equal(result.attachments.length, 1);
  assert.equal(result.attachments[0].name, '课件.pdf');
});

test('inferExtension 和文件名清理', () => {
  assert.equal(downloader.inferExtension('a.PPTX', ''), 'pptx');
  assert.equal(downloader.inferExtension('', '.pdf'), 'pdf');
  assert.equal(downloader.inferExtension('', '', 'insertdoc-online-ppt'), 'ppt');
  assert.equal(downloader.sanitizeFilename('a<b>:"c"/\\d?*.pptx'), 'a_b___c___d__.pptx');
  assert.equal(downloader.sanitizeFilename('CON.pptx'), '_CON.pptx');
  assert.equal(downloader.sanitizeFilename('  .  '), 'file');
});

test('parseChaoxingUrl 支持大小写参数名', () => {
  const parsed = downloader.parseChaoxingUrl(
    'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1&courseId=2&clazzid=3&cpi=4&enc=abc'
  );
  assert.equal(parsed.chapterId, '1');
  assert.equal(parsed.courseId, '2');
  assert.equal(parsed.clazzid, '3');
  assert.equal(parsed.cpi, '4');
});

test('CookieJar 只对匹配域名和路径发送 Cookie', () => {
  const jar = new lib.CookieJar([
    { name: '_uid', value: 'u1', domain: '.chaoxing.com', path: '/' },
    { name: 'hostonly', value: 'h', domain: 'mooc1.chaoxing.com', path: '/' },
    { name: 'other', value: 'x', domain: '.example.com', path: '/' },
  ]);
  const header = jar.headerFor('https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?x=1');
  assert.match(header, /_uid=u1/);
  assert.match(header, /hostonly=h/);
  assert.doesNotMatch(header, /other=x/);
  assert.equal(jar.headerFor('https://cdn.other.com/file.pdf'), '');
  assert.equal(jar.headerFor('https://cdn.example.com/file.pdf'), 'other=x');
  assert.equal(jar.headerFor('https://pan-yz.chaoxing.com/x'), '_uid=u1');
});

test('magicLooksLikeExtension 基本识别', () => {
  assert.equal(downloader.magicLooksLikeExtension(Buffer.from('%PDF-1.7'), 'pdf').ok, true);
  assert.equal(downloader.magicLooksLikeExtension(Buffer.from('PK\u0003\u0004xxxx'), 'pptx').ok, true);
  assert.equal(downloader.magicLooksLikeExtension(Buffer.from('<html>'), 'pdf').ok, false);
});

test('parseCookieFileText 支持原始 Cookie 头、JSON 与 cURL 文本', () => {
  const raw = lib.parseCookieFileText('_uid=u1; _d=d1; vc3=v1');
  assert.deepEqual(
    raw.map((item) => `${item.name}=${item.value}`),
    ['_uid=u1', '_d=d1', 'vc3=v1']
  );

  const json = lib.parseCookieFileText(JSON.stringify({ cookies: [{ name: '_uid', value: 'u2', domain: '.chaoxing.com' }] }));
  assert.equal(json[0].name, '_uid');
  assert.equal(json[0].domain, '.chaoxing.com');

  const curl = `curl 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?x=1' \\
    -H 'User-Agent: Mozilla/5.0' \\
    -H 'cookie: _uid=u3; _d=d3; vc3=v3' \\
    --data-raw 'a=b'`;
  const fromCurl = lib.parseCookieFileText(curl);
  assert.deepEqual(
    fromCurl.map((item) => `${item.name}=${item.value}`),
    ['_uid=u3', '_d=d3', 'vc3=v3']
  );

  const curlOption = `curl "https://mooc1.chaoxing.com/" -b "_uid=u4; _d=d4"`;
  const fromOption = lib.parseCookieFileText(curlOption);
  assert.deepEqual(
    fromOption.map((item) => `${item.name}=${item.value}`),
    ['_uid=u4', '_d=d4']
  );
});
