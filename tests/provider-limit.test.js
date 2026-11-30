'use strict';
const assert = require('node:assert/strict');
const {createController} = require('../src/main.js');

const limitMessage = 'HTTP 400: 当前会话模型已回复 100 轮，达到上限';
const messages = Array.from({length: 100}, (_, i) => [
  {id: `u-${i}`, role: 'user', content: i === 0 ? '完成这个项目并运行测试' : `第 ${i + 1} 轮继续任务`, timestamp: i * 2 + 1},
  {id: `a-${i}`, role: 'assistant', content: `第 ${i + 1} 轮执行记录`, timestamp: i * 2 + 2},
]).flat();

(async () => {
  const files = new Map();
  const calls = [];
  let created = 0;
  const host = async (method, args) => {
    calls.push({method, args});
    if (method === 'host.fs.read') {
      if (!files.has(args.path)) throw Object.assign(new Error('not a file'), {code: 'FILE_NOT_FOUND'});
      return {content: files.get(args.path)};
    }
    if (method === 'host.fs.write') { files.set(args.path, args.content); return {ok: true}; }
    if (method === 'host.fs.mkdir' || method === 'host.notify') return {ok: true};
    if (method === 'host.chat.getRunState') return {run: {running: false, status: 'error', error: limitMessage}};
    if (method === 'host.chat.getSession') return {session: {id: args.sessionId, title: '100轮测试任务', mode: 'BUILD'}};
    if (method === 'host.chat.listMessages') return {hasMore: false, messages};
    if (method === 'host.chat.createSession') return {session: {id: `continued-${++created}`}};
    if (method === 'host.chat.openSession' || method === 'host.chat.sendMessage') return {accepted: true};
    throw new Error('unexpected method: ' + method);
  };

  const controller = createController(host);
  const event = id => ({scope: 'main', status: 'error', sessionId: id, runId: `run-${id}`, toolCalls: 1, mode: 'BUILD'});
  const first = await controller.handle('hooks.finished', event('original'));
  assert.deepEqual(first, {source: 'original', target: 'continued-1', phase: 'queued'});
  const firstSend = calls.find(x => x.method === 'host.chat.sendMessage');
  assert.match(firstSend.args.text, /完成这个项目并运行测试/);
  assert.match(firstSend.args.text, /第 100 轮执行记录/);

  const second = await controller.handle('hooks.finished', event('continued-1'));
  assert.deepEqual(second, {source: 'continued-1', target: 'continued-2', phase: 'queued'});
  const third = await controller.handle('hooks.finished', event('continued-2'));
  assert.deepEqual(third, {source: 'continued-2', target: 'continued-3', phase: 'queued'});
  const fourth = await controller.handle('hooks.finished', {...event('continued-3'), toolCalls: 0});
  assert.deepEqual(fourth, {source: 'continued-3', target: 'continued-4', phase: 'queued'});
  assert.equal(calls.filter(x => x.method === 'host.chat.createSession').length, 4);

  const state = JSON.parse(files.get('data://state.json'));
  assert.equal(state.records.length, 4);
  assert.deepEqual(state.records.map(x => x.chain), [1, 2, 3, 4]);
  console.log('pass: each confirmed 100-round limit queues a continuation, including zero-tool fourth run');
})();
