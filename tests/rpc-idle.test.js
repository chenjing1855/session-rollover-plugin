'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const readline = require('node:readline');
const {spawn} = require('node:child_process');
const target = path.resolve(process.argv[2] || path.join(__dirname, '../dist/main.js'));
const child = spawn(process.execPath, [target], {stdio: ['pipe', 'pipe', 'pipe']});
const files = new Map();
let finishedAck = false, created = 0, sent = 0, stderr = '';
let run = {running: true, status: 'running', startedAt: 1000};
const event = {scope: 'main', status: 'error', sessionId: 'old', runId: 'rpc-run', toolCalls: 0, mode: 'AUTO'};
const limit = 'HTTP 400: 当前会话模型已回复 100 轮，达到上限';
const write = value => child.stdin.write(JSON.stringify(value) + '\n');
let completed = false;
function finish(error) {
  if (completed) return; completed = true; clearTimeout(timer);
  if (error) { console.error(error.stack || error); process.exitCode = 1; child.kill(); }
  else child.stdin.end();
}
const timer = setTimeout(() => finish(new Error('JSON-RPC rollover timed out; stderr=' + stderr)), 5000);
child.stderr.on('data', d => { stderr += d; });
child.on('error', finish);
child.on('exit', code => {
  if (!completed) return finish(new Error('runtime exited before verification: ' + code));
  if (!process.exitCode) {
    assert.equal(code, 0); assert.equal(stderr, '');
    console.log(JSON.stringify({kind: 'real Node plugin process / mock JSON-RPC host', hookAcknowledgedBeforeIdle: finishedAck, created, sent, exitStatus: code}));
  }
});
const lines = readline.createInterface({input: child.stdout});
lines.on('line', line => {
  try {
    const m = JSON.parse(line);
    if (!m.method) {
      assert.ok(!m.error, JSON.stringify(m.error));
      if (m.id === 'request-hook') {
        assert.equal(m.result.observed, '轮数上限错误已保存');
        write({jsonrpc: '2.0', id: 'finished-hook', method: 'hook.invoke', params: {handler: 'hooks.finished', args: event}});
      } else if (m.id === 'finished-hook') {
        assert.equal(m.result.pending, '等待宿主结束本轮运行');
        finishedAck = true;
        run = {running: false, status: 'error', error: null, startedAt: 1000};
      } else if (m.id === 'replay') {
        assert.equal(m.result.skipped, '此次运行已有交接记录');
        assert.equal(created, 1); assert.equal(sent, 1);
        const state = JSON.parse(files.get('data://state.json'));
        assert.equal(state.records[0].phase, 'queued');
        finish();
      }
      return;
    }
    let result;
    const args = m.params;
    if (m.method === 'host.fs.read') {
      if (!files.has(args.path)) {
        write({jsonrpc: '2.0', id: m.id, error: {code: 'FILE_NOT_FOUND', message: 'not a file'}}); return;
      }
      result = {content: files.get(args.path)};
    } else if (m.method === 'host.fs.write') { files.set(args.path, args.content); result = {}; }
    else if (m.method === 'host.fs.mkdir') result = {};
    else if (m.method === 'host.chat.getRunState') result = {run};
    else if (m.method === 'host.chat.getSession') result = {session: {title: 'RPC 回归任务', mode: 'AUTO'}};
    else if (m.method === 'host.chat.listMessages') result = {messages: [{id: 'u1', role: 'user', content: '继续旧任务', timestamp: 1}], hasMore: false};
    else if (m.method === 'host.chat.createSession') {
      assert.equal(finishedAck, true); assert.equal(run.running, false); assert.equal(args.mode, 'plan');
      created++; result = {session: {id: 'new-1'}};
    } else if (m.method === 'host.chat.openSession') result = {accepted: true};
    else if (m.method === 'host.chat.sendMessage') { sent++; result = {accepted: true}; }
    else if (m.method === 'host.notify') {
      assert.match(args.body, /已创建续接会话/); result = {};
      write({jsonrpc: '2.0', id: m.id, result});
      write({jsonrpc: '2.0', id: 'replay', method: 'hook.invoke', params: {handler: 'hooks.finished', args: event}});
      return;
    } else throw new Error('unexpected method: ' + m.method);
    write({jsonrpc: '2.0', id: m.id, result});
  } catch (e) { finish(e); }
});
write({jsonrpc: '2.0', id: 'request-hook', method: 'hook.invoke', params: {handler: 'hooks.requestFinished', args: {...event, errorCode: limit}}});
