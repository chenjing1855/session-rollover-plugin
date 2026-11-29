'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const pages = path.join(__dirname, '..', 'pages');
const html = fs.readFileSync(path.join(pages, 'config.html'), 'utf8');
const bridgeAt = html.indexOf('/__aicode/aicode.js');
const scriptAt = html.indexOf('config.js');
assert.ok(bridgeAt >= 0, 'config.html 必须引入 /__aicode/aicode.js');
assert.ok(scriptAt > bridgeAt, '桥脚本必须在 config.js 之前加载');

const source = fs.readFileSync(path.join(pages, 'config.js'), 'utf8');
const elements = new Map();
for (const id of ['status', 'toggle', 'refresh']) {
  elements.set(id, {
    id,
    textContent: '',
    listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; }
  });
}

const calls = [];
let mockEnabled = true;
const window = {
  aicode: {
    invoke: async (handler, args) => {
      calls.push({ handler, args });
      if (handler === 'ui.status') {
        return {
          enabled: mockEnabled,
          records: [{ createdAt: 1760000000000, source: 's1', target: 't1', phase: 'queued' }]
        };
      }
      if (handler === 'ui.toggle') {
        mockEnabled = args.enabled;
        return { enabled: mockEnabled };
      }
      throw new Error('unexpected handler: ' + handler);
    }
  }
};
const document = { getElementById: id => elements.get(id) || null };

new Function('window', 'document', source)(window, document);

(async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  const status = elements.get('status');
  const toggle = elements.get('toggle');
  assert.match(status.textContent, /状态：已启用/);
  assert.match(status.textContent, /交接记录：1/);
  assert.strictEqual(toggle.textContent, '停用自动续接');

  await toggle.listeners.click();
  for (let i = 0; i < 10 && !calls.some(call => call.handler === 'ui.toggle'); i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  for (let i = 0; i < 10 && calls.at(-1).handler !== 'ui.status'; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.strictEqual(calls.find(call => call.handler === 'ui.toggle').args.enabled, false);
  assert.match(status.textContent, /状态：已停用/);
  console.log('pass: config page loads bridge before script and toggles state');
})().catch(error => {
  console.error('fail:', error.message);
  process.exitCode = 1;
});
