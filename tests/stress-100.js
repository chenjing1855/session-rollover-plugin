'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const target = path.resolve(process.argv[2] || path.join(__dirname, '../dist/main.js'));
const output = path.resolve(process.argv[3] || path.join(__dirname, '../verification/stress-100.json'));
const {createController} = require(target);
const limit = 'HTTP 400: 当前会话模型已回复 100 轮，达到上限';
const report = {kind: 'mock-host integration; no live model rounds or UI actions', target, sha256: crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex'), startedAt: new Date().toISOString(), checks: []};
function fixture() {
  const files = new Map(), calls = [], sessions = new Map();
  let created = 0;
  function add(id, error = limit) {
    sessions.set(id, {error, messages: Array.from({length: 100}, (_, i) => [
      {id: `${id}-u-${i}`, role: 'user', content: `TASK_${id} ROUND_${i + 1}`, timestamp: i * 2 + 1},
      {id: `${id}-a-${i}`, role: 'assistant', content: `RESULT_${id} ROUND_${i + 1}`, timestamp: i * 2 + 2}
    ]).flat()});
  }
  const host = async (method, args) => {
    calls.push({method, args});
    if (method === 'host.fs.read') {
      if (!files.has(args.path)) throw Object.assign(new Error('not a file'), {code: 'FILE_NOT_FOUND'});
      return {content: files.get(args.path)};
    }
    if (method === 'host.fs.write') { files.set(args.path, args.content); return {ok: true}; }
    if (method === 'host.fs.mkdir' || method === 'host.notify') return {ok: true};
    if (method === 'host.chat.getRunState') return {run: {running: false, status: 'error', error: sessions.get(args.sessionId).error}};
    if (method === 'host.chat.getSession') { assert.ok(sessions.has(args.sessionId)); return {session: {id: args.sessionId, title: args.sessionId, mode: 'BUILD'}}; }
    if (method === 'host.chat.listMessages') {
      const all = sessions.get(args.sessionId).messages.filter(m => args.before === undefined || m.timestamp < args.before);
      return {messages: all.slice(-50), hasMore: all.length > 50};
    }
    if (method === 'host.chat.createSession') { const id = `new-${++created}`; add(id); return {session: {id}}; }
    if (method === 'host.chat.openSession' || method === 'host.chat.sendMessage') { assert.ok(sessions.has(args.sessionId)); return {accepted: true}; }
    throw new Error(method);
  };
  return {files, calls, add, controller: createController(host)};
}
const event = (id, status = 'error', round = 1) => ({scope: 'main', status, sessionId: id, runId: `${id}-run-${round}`, toolCalls: 1, mode: 'AUTO'});
const count = (f, name) => f.calls.filter(x => x.method === name).length;
async function check(name, fn) {
  const result = await fn();
  report.checks.push({name, passed: true, ...result});
  console.log(JSON.stringify(report.checks.at(-1)));
}
(async () => {
  await check('100 successful finished events do not switch sessions', async () => {
    const f = fixture(); f.add('active');
    for (let i = 1; i <= 100; i++) assert.equal((await f.controller.handle('hooks.finished', event('active', 'success', i))).skipped, '非主会话上限错误事件');
    assert.equal(count(f, 'host.chat.createSession'), 0);
    assert.equal(count(f, 'host.chat.openSession'), 0);
    return {rounds: 100, created: 0, opened: 0};
  });
  await check('100 independent limit events preserve session isolation and archives', async () => {
    const f = fixture();
    for (let i = 1; i <= 100; i++) f.add(`source-${i}`);
    const results = await Promise.all(Array.from({length: 100}, (_, i) => f.controller.handle('hooks.finished', event(`source-${i + 1}`))));
    assert.equal(count(f, 'host.chat.createSession'), 100);
    const records = JSON.parse(f.files.get('data://state.json')).records;
    assert.equal(records.length, 100);
    for (let i = 0; i < 100; i++) {
      const source = `source-${i + 1}`, targetId = `new-${i + 1}`;
      assert.deepEqual(results[i], {source, target: targetId, phase: 'queued'});
      const sends = f.calls.filter(c => c.method === 'host.chat.sendMessage' && c.args.sessionId === targetId);
      assert.equal(sends.length, 1);
      const txt = sends[0].args.text;
      assert.ok(txt.includes(`TASK_${source} ROUND_1\n`));
      assert.ok(txt.includes(`RESULT_${source} ROUND_100`));
      const markers = [...txt.matchAll(/(?:TASK|RESULT)_(source-\d+) ROUND_/g)].map(m => m[1]);
      assert.ok(markers.length > 0);
      assert.ok(markers.every(x => x === source));
      const archives = records[i].archives.map(p => JSON.parse(f.files.get(p))).flat();
      assert.equal(archives.length, 200);
      assert.equal(new Set(archives.map(m => m.id)).size, 200);
      assert.ok(archives.every(m => m.id.startsWith(`${source}-`)));
      assert.equal(records[i].phase, 'queued');
    }
    return {rounds: 100, created: 100, queued: 100, crossSessionLeaks: 0, archivedMessages: 20000};
  });
  await check('100 distinct runs on one source queue continuations with independent archives', async () => {
    const f = fixture(); f.add('same-source');
    const results = await Promise.all(Array.from({length: 100}, (_, i) => f.controller.handle('hooks.finished', event('same-source', 'error', i + 1))));
    const records = JSON.parse(f.files.get('data://state.json')).records;
    assert.equal(records.length, 100);
    assert.equal(count(f, 'host.chat.createSession'), 100);
    assert.equal(count(f, 'host.chat.openSession'), 100);
    assert.equal(count(f, 'host.chat.sendMessage'), 100);
    assert.equal(new Set(records.map(r => r.target)).size, 100);
    assert.equal(new Set(records.map(r => r.packetPath)).size, 100);
    assert.equal(new Set(records.map(r => path.dirname(r.packetPath))).size, 100);
    const archivePaths = records.flatMap(r => r.archives);
    assert.equal(new Set(archivePaths).size, archivePaths.length);
    for (let i = 0; i < 100; i++) {
      const r = records[i];
      assert.deepEqual(results[i], {source: 'same-source', target: `new-${i + 1}`, phase: 'queued'});
      assert.equal(r.source, 'same-source');
      assert.equal(r.runId, `same-source-run-${i + 1}`);
      assert.equal(r.phase, 'queued');
      assert.equal(r.chain, 1);
      assert.ok(r.archives.length > 0);
      assert.ok(r.archives.every(p => path.dirname(p) === path.dirname(r.packetPath)));
      const messages = r.archives.map(p => JSON.parse(f.files.get(p))).flat();
      assert.equal(messages.length, 200);
      assert.equal(new Set(messages.map(m => m.id)).size, 200);
      assert.ok(messages.every(m => m.id.startsWith('same-source-')));
      const sends = f.calls.filter(c => c.method === 'host.chat.sendMessage' && c.args.sessionId === r.target);
      assert.equal(sends.length, 1);
      assert.equal(sends[0].args.text, f.files.get(r.packetPath));
      assert.ok(sends[0].args.text.includes('TASK_same-source ROUND_1\n'));
      assert.ok(sends[0].args.text.includes('RESULT_same-source ROUND_100'));
    }
    const persisted = f.files.get('data://state.json');
    const replayed = await Promise.all(Array.from({length: 100}, (_, i) => f.controller.handle('hooks.finished', event('same-source', 'error', i + 1))));
    assert.ok(replayed.every(r => r.skipped === '此次运行已有交接记录'));
    assert.equal(count(f, 'host.chat.createSession'), 100);
    assert.equal(count(f, 'host.chat.sendMessage'), 100);
    assert.equal(f.files.get('data://state.json'), persisted);
    return {rounds: 100, created: 100, queued: 100, duplicateSkips: 100, independentArchiveDirectories: 100, archiveFiles: archivePaths.length, archivedMessages: 20000};
  });
  await check('100 concurrent duplicate events create one continuation', async () => {
    const f = fixture(); f.add('duplicate');
    const results = await Promise.all(Array.from({length: 100}, () => f.controller.handle('hooks.finished', event('duplicate'))));
    assert.equal(results.filter(r => r.phase === 'queued').length, 1);
    assert.equal(results.filter(r => r.skipped === '此次运行已有交接记录').length, 99);
    assert.equal(count(f, 'host.chat.createSession'), 1);
    return {rounds: 100, created: 1, duplicateSkips: 99};
  });
  await check('100 confirmed limit errors continue regardless of tool progress or chain length', async () => {
    const f = fixture(); f.add('chain'); let current = 'chain', queued = 0;
    for (let i = 1; i <= 100; i++) {
      const r = await f.controller.handle('hooks.finished', {...event(current, 'error', i), toolCalls: 0});
      assert.equal(r.phase, 'queued'); current = r.target; queued++;
    }
    assert.equal(queued, 100);
    const records = JSON.parse(f.files.get('data://state.json')).records;
    assert.equal(records.at(-1).chain, 100);
    return {rounds: 100, queued, lastChain: records.at(-1).chain};
  });
  report.finishedAt = new Date().toISOString();
  report.passed = true;
  fs.mkdirSync(path.dirname(output), {recursive: true});
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(`REPORT ${output}`);
})().catch(e => { report.passed = false; report.error = e.stack; fs.mkdirSync(path.dirname(output), {recursive: true}); fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n'); console.error(e.stack); process.exitCode = 1; });
