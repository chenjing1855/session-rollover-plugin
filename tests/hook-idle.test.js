'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {createController} = require(path.resolve(process.argv[2] || path.join(__dirname, '../src/main.js')));
const observe = process.argv.includes('--observe');
const limit = 'HTTP 400: 当前会话模型已回复 100 轮，达到上限';
const event = {scope: 'main', status: 'error', sessionId: 'old', runId: 'run-1', toolCalls: 1, mode: 'AUTO'};
const pause = () => new Promise(resolve => setTimeout(resolve, 50));
function fixture(options = {}) {
  const files = new Map(), calls = [];
  const f = {run: {running: true, status: 'running', startedAt: 1000}, created: 0, sent: 0, files, calls};
  f.host = async (method, args) => {
    calls.push({method, args});
    if (method === 'host.fs.read') {
      if (!files.has(args.path)) throw Object.assign(new Error('not a file'), {code: 'FILE_NOT_FOUND'});
      return {content: files.get(args.path)};
    }
    if (method === 'host.fs.write') { files.set(args.path, args.content); return {}; }
    if (method === 'host.fs.mkdir' || method === 'host.notify') return {};
    if (method === 'host.chat.getRunState') {
      if (f.readError) throw new Error('STATE_READ_FAILED');
      return {run: {...f.run}};
    }
    if (method === 'host.chat.getSession') return {session: {id: 'old', title: '旧任务', mode: 'AUTO'}};
    if (method === 'host.chat.listMessages') return {hasMore: false, messages: [{id: 'u1', role: 'user', content: '修复项目并验证回滚', timestamp: 1}]};
    if (method === 'host.chat.createSession') {
      assert.equal(f.run.running, false, 'must wait for idle');
      assert.equal(args.mode, 'plan');
      return {session: {id: `new-${++f.created}`}};
    }
    if (method === 'host.chat.openSession') return {accepted: true};
    if (method === 'host.chat.sendMessage') {
      f.sent++;
      if (options.sendTimeout) throw new Error('HOST_TIMEOUT: host.chat.sendMessage');
      return {accepted: true};
    }
    throw new Error('unexpected host method ' + method);
  };
  f.controller = createController(f.host, {idleDelayMs: 2, maxIdleChecks: 3});
  f.idle = (error = limit, status = 'error') => { f.run = {running: false, status, error, startedAt: 1000}; };
  return f;
}
const results = [];
async function check(name, test) {
  try { const behavior = await test(); results.push({name, passed: true, ...behavior}); }
  catch (e) { results.push({name, passed: false, error: e.message}); }
}
(async () => {
  await check('finished hook acknowledges before idle, then creates and sends once', async () => {
    const f = fixture();
    const ack = await f.controller.handle('hooks.finished', event);
    const beforeIdle = f.created;
    f.idle(); await pause();
    assert.equal(beforeIdle, 0); assert.equal(f.created, 1); assert.equal(f.sent, 1);
    return {ack, beforeIdle, created: f.created, sent: f.sent};
  });
  await check('request error survives empty final run.error', async () => {
    const f = fixture();
    await f.controller.handle('hooks.requestFinished', {...event, errorCode: limit});
    await f.controller.handle('hooks.finished', event);
    f.idle(null); await pause();
    assert.equal(f.created, 1); assert.equal(f.sent, 1);
    return {created: f.created, sent: f.sent};
  });
  await check('captured 400 limit outranks successful final status and goal blocked text', async () => {
    const f = fixture();
    await f.controller.handle('hooks.requestFinished', {...event, errorCode: limit});
    await f.controller.handle('hooks.finished', {...event, status: 'success'});
    f.idle('目标自主循环连续 3 轮无进展，已置为「受阻」并停止。', 'success'); await pause();
    assert.equal(f.created, 1); assert.equal(f.sent, 1);
    return {created: f.created, sent: f.sent};
  });
  await check('concurrent duplicate hooks and restart do not resend', async () => {
    const f = fixture();
    await Promise.all(Array.from({length: 8}, () => f.controller.handle('hooks.finished', event)));
    f.idle(); await pause();
    await f.controller.handle('hooks.finished', event);
    await createController(f.host).handle('hooks.finished', event);
    assert.equal(f.created, 1); assert.equal(f.sent, 1);
    return {duplicateEvents: 10, created: f.created, sent: f.sent};
  });
  await check('cancelled after hook never creates', async () => {
    const f = fixture(); await f.controller.handle('hooks.finished', event);
    f.idle(limit, 'cancelled'); await pause();
    assert.equal(f.created, 0); return {created: f.created};
  });
  await check('new run replaces original pending check', async () => {
    const f = fixture(); await f.controller.handle('hooks.finished', event);
    f.run = {running: false, status: 'error', error: limit, startedAt: 2000}; await pause();
    assert.equal(f.created, 0); return {created: f.created};
  });
  await check('generic HTTP 400 never creates', async () => {
    const f = fixture(); await f.controller.handle('hooks.finished', event);
    f.idle('HTTP 400 invalid request'); await pause();
    assert.equal(f.created, 0); return {created: f.created};
  });
  await check('ordinary goal blocked notice never creates', async () => {
    const f = fixture(); f.idle('目标自主循环连续 3 轮无进展，已置为「受阻」并停止。', 'success');
    await f.controller.handle('hooks.finished', {...event, status: 'success'}); await pause();
    assert.equal(f.created, 0); return {created: f.created};
  });
  await check('subagent limit never creates', async () => {
    const f = fixture(); f.idle();
    await f.controller.handle('hooks.finished', {...event, scope: 'subagent'});
    assert.equal(f.created, 0); return {created: f.created};
  });
  await check('different run cannot borrow request error', async () => {
    const f = fixture();
    try { await f.controller.handle('hooks.requestFinished', {...event, errorCode: limit}); } catch (e) { if (!observe) throw e; }
    f.idle('HTTP 400 invalid request');
    await f.controller.handle('hooks.finished', {...event, runId: 'run-2'}); await pause();
    assert.equal(f.created, 0); return {created: f.created};
  });
  await check('pending wait is bounded and diagnostic persists', async () => {
    const f = fixture(); await f.controller.handle('hooks.finished', event); await pause();
    assert.equal(f.created, 0);
    const state = JSON.parse(f.files.get('data://state.json'));
    assert.equal(state.lastCheck.reason, '等待宿主结束超时');
    const reads = f.calls.filter(c => c.method === 'host.chat.getRunState').length;
    assert.equal(reads, 4); return {created: f.created, stateReads: reads, reason: state.lastCheck.reason};
  });
  await check('deferred host error is reported and stored', async () => {
    const f = fixture(); await f.controller.handle('hooks.finished', event); f.readError = true; await pause();
    const state = JSON.parse(f.files.get('data://state.json'));
    assert.equal(state.lastCheck.reason, 'STATE_READ_FAILED');
    assert.equal(f.created, 0); return {reason: state.lastCheck.reason, created: f.created};
  });
  await check('uncertain send is persisted and replay never resends', async () => {
    const f = fixture({sendTimeout: true});
    await f.controller.handle('hooks.finished', event); f.idle(); await pause();
    await f.controller.handle('hooks.finished', event);
    const state = JSON.parse(f.files.get('data://state.json'));
    assert.equal(state.records[0].phase, 'sending');
    assert.equal(state.records[0].error, 'HOST_TIMEOUT: host.chat.sendMessage');
    assert.equal(f.created, 1); assert.equal(f.sent, 1);
    return {phase: state.records[0].phase, created: f.created, sent: f.sent};
  });
  await check('confirmed limit is not blocked by zero tool calls or chain length', async () => {
    const f = fixture(); f.idle();
    f.files.set('data://state.json', JSON.stringify({version: 1, enabled: true, records: [{source: 'ancestor', runId: 'ancestor-run', target: 'old', chain: 3, phase: 'queued'}]}));
    const result = await f.controller.handle('hooks.finished', {...event, toolCalls: 0});
    assert.equal(result.phase, 'queued'); assert.equal(f.created, 1);
    return {created: f.created, chain: JSON.parse(f.files.get('data://state.json')).records.at(-1).chain};
  });
  await check('disabled plugin never schedules or creates', async () => {
    const f = fixture(); f.files.set('data://state.json', JSON.stringify({version: 1, enabled: false, records: []}));
    const result = await f.controller.handle('hooks.finished', event); await pause();
    assert.equal(result.skipped, 'disabled'); assert.equal(f.created, 0);
    assert.equal(f.calls.filter(c => c.method === 'host.chat.getRunState').length, 0);
    return {created: f.created};
  });
  await check('successful request cannot arm rollover evidence', async () => {
    const f = fixture();
    try { await f.controller.handle('hooks.requestFinished', {...event, status: 'success', errorCode: limit}); } catch (e) { if (!observe) throw e; }
    f.idle(null); await f.controller.handle('hooks.finished', event); await pause();
    assert.equal(f.created, 0); return {created: f.created};
  });
  console.log(JSON.stringify({kind: 'mock host; reproduces finished-hook-before-idle ordering', target: process.argv[2] || 'src/main.js', checks: results, passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length}, null, 2));
  if (!observe && results.some(r => !r.passed)) process.exitCode = 1;
})().catch(e => { console.error(e.stack); process.exitCode = 1; });
