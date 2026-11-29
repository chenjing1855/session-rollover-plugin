'use strict';
const assert = require('node:assert/strict');
const {createController, packet, limitError} = require('../src/main.js');

assert.equal(limitError('HTTP 400: 当前会话模型已回复 100 轮，达到上限'), true);
assert.equal(limitError('HTTP 400: invalid request'), false);
assert.match(packet([{role: 'user', content: '修复任务'}], 'old', [], 'BUILD'), /修复任务/);

(async () => {
  const files = new Map();
  const calls = [];
  let nextId = 0;
  let sendTimeout = false;
  const host = async (method, args) => {
    calls.push([method, args]);
    if (method === 'host.fs.read') {
      if (!files.has(args.path)) throw Object.assign(new Error('not a file'), {code: 'FILE_NOT_FOUND'});
      return {content: files.get(args.path)};
    }
    if (method === 'host.fs.write') { files.set(args.path, args.content); return {ok: true}; }
    if (method === 'host.fs.mkdir' || method === 'host.notify') return {ok: true};
    if (method === 'host.chat.getRunState') return {run: {running: false, status: 'error', error: 'HTTP 400: 当前会话模型已回复 100 轮，达到上限'}};
    if (method === 'host.chat.getSession') return {session: {id: args.sessionId, title: '原任务', mode: 'BUILD'}};
    if (method === 'host.chat.listMessages') return {hasMore: false, messages: [
      {id: 'u1', role: 'user', content: '修复代码并运行测试', timestamp: 1000},
      {id: 'a1', role: 'assistant', content: '正在检查', timestamp: 2000},
      {id: 'u2', role: 'user', content: '继续执行，不要只给方案', timestamp: 3000},
    ]};
    if (method === 'host.chat.createSession') return {session: {id: 'new-' + (++nextId)}};
    if (method === 'host.chat.sendMessage' && sendTimeout) throw new Error('HOST_TIMEOUT: host.chat.sendMessage');
    if (method === 'host.chat.openSession' || method === 'host.chat.sendMessage') return {accepted: true};
    throw new Error('unexpected host method ' + method);
  };
  const controller = createController(host);
  const result = await controller.handle('hooks.finished', {scope: 'main', status: 'error', sessionId: 'old-1', runId: 'run-1', toolCalls: 4, mode: 'BUILD'});
  assert.equal(result.phase, 'queued');
  assert.equal(result.target, 'new-1');
  const state = JSON.parse(files.get('data://state.json'));
  assert.equal(state.records.length, 1);
  assert.equal(state.records[0].phase, 'queued');
  assert.ok(files.has(state.records[0].packetPath));
  const event = runId => ({scope: 'main', status: 'error', sessionId: 'old-1', runId, toolCalls: 4, mode: 'BUILD'});
  const count = method => calls.filter(([name]) => name === method).length;
  assert.equal((await controller.handle('hooks.finished', event('run-1'))).skipped, '此次运行已有交接记录');
  assert.equal(count('host.chat.createSession'), 1);
  assert.equal(count('host.chat.sendMessage'), 1);

  assert.deepEqual(await controller.handle('hooks.finished', event('run-2')), {source: 'old-1', target: 'new-2', phase: 'queued'});
  assert.equal((await controller.handle('hooks.finished', event('run-2'))).skipped, '此次运行已有交接记录');
  const queued = JSON.parse(files.get('data://state.json')).records;
  assert.deepEqual(queued.map(r => [r.source, r.runId, r.phase]), [['old-1', 'run-1', 'queued'], ['old-1', 'run-2', 'queued']]);
  assert.notEqual(queued[0].packetPath, queued[1].packetPath);
  assert.equal(count('host.chat.createSession'), 2);
  assert.equal(count('host.chat.sendMessage'), 2);

  const rebuilt = createController(host);
  for (const runId of ['run-1', 'run-2']) {
    assert.equal((await rebuilt.handle('hooks.finished', event(runId))).skipped, '此次运行已有交接记录');
  }
  assert.equal(count('host.chat.createSession'), 2);
  assert.equal(count('host.chat.sendMessage'), 2);
  assert.equal(JSON.parse(files.get('data://state.json')).records.length, 2);
  console.log('pass: rollover persistence, two runs on one source, duplicate guard after controller rebuild');

  sendTimeout = true;
  assert.deepEqual(await rebuilt.handle('hooks.finished', event('run-3')), {source: 'old-1', target: 'new-3', phase: 'sending', error: 'HOST_TIMEOUT: host.chat.sendMessage'});
  const uncertainState = files.get('data://state.json');
  const uncertain = JSON.parse(uncertainState).records;
  assert.equal(uncertain.length, 3);
  assert.deepEqual(uncertain.map(r => r.runId), ['run-1', 'run-2', 'run-3']);
  assert.equal(uncertain[2].phase, 'sending');
  assert.equal(uncertain[2].error, 'HOST_TIMEOUT: host.chat.sendMessage');
  assert.ok(files.has(uncertain[2].packetPath));
  assert.equal(count('host.chat.createSession'), 3);
  assert.equal(count('host.chat.sendMessage'), 3);
  sendTimeout = false;
  for (const current of [rebuilt, createController(host)]) {
    assert.equal((await current.handle('hooks.finished', event('run-3'))).skipped, '此次运行已有交接记录');
  }
  assert.equal(count('host.chat.createSession'), 3);
  assert.equal(count('host.chat.sendMessage'), 3);
  assert.equal(files.get('data://state.json'), uncertainState);
  console.log('pass: new-run send timeout persists sending state; replay and controller rebuild never resend');
})().catch(e => { console.error(e.stack); process.exitCode = 1; });
