'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {createController} = require(path.resolve(process.argv[2] || path.join(__dirname, '../src/main.js')));
(async () => {
  const results = [];
  for (const originalMode of ['AUTO', 'BUILD', 'PLAN']) {
    const files = new Map();
    let targetMode;
    let handoff;
    const host = async (method, args) => {
      if (method === 'host.fs.read') {
        if (!files.has(args.path)) throw Object.assign(new Error('not a file'), {code: 'FILE_NOT_FOUND'});
        return {content: files.get(args.path)};
      }
      if (method === 'host.fs.write') { files.set(args.path, args.content); return {}; }
      if (method === 'host.fs.mkdir' || method === 'host.notify') return {};
      if (method === 'host.chat.getRunState') return {run: {running: false, status: 'error', error: 'HTTP 400: 当前会话模型已回复 100 轮，达到上限'}};
      if (method === 'host.chat.getSession') return {session: {title: '模式测试', mode: originalMode}};
      if (method === 'host.chat.listMessages') return {messages: [{id: 'u1', role: 'user', content: '继续任务', timestamp: 1}], hasMore: false};
      if (method === 'host.chat.createSession') { targetMode = args.mode; return {session: {id: 'new'}}; }
      if (method === 'host.chat.openSession') return {accepted: true};
      if (method === 'host.chat.sendMessage') { handoff = args.text; return {accepted: true}; }
      throw new Error(method);
    };
    const result = await createController(host).handle('hooks.finished', {scope: 'main', status: 'error', sessionId: 'old', runId: 'run-1', toolCalls: 1, mode: originalMode});
    assert.equal(result.phase, 'queued');
    assert.ok(handoff.includes(`旧模式：${originalMode}`));
    const fixedPlanNotice = handoff.includes('新会话固定为 PLAN 模式');
    if (!process.argv.includes('--observe')) {
      assert.equal(targetMode, 'plan');
      assert.equal(fixedPlanNotice, true);
    }
    results.push({from: originalMode, to: targetMode, fixedPlanNotice, phase: result.phase});
  }
  console.log(JSON.stringify(results));
})().catch(e => { console.error(e.stack); process.exitCode = 1; });
