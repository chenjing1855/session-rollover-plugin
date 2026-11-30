(() => {
  const status = document.getElementById('status');
  const toggle = document.getElementById('toggle');
  const refresh = document.getElementById('refresh');
  let enabled = true;
  const bridge = () => {
    if (!window.aicode) throw new Error('页面桥未加载：缺少 /__aicode/aicode.js');
    return window.aicode;
  };
  async function load() {
    try {
      const state = await bridge().invoke('ui.status', {});
      enabled = state.enabled;
      toggle.textContent = enabled ? '停用自动续接' : '启用自动续接';
      const records = Array.isArray(state.records) ? state.records : [];
      status.textContent = `状态：${enabled ? '已启用' : '已停用'}\n交接记录：${records.length}\n` +
        (state.lastCheck ? `最近检查：${state.lastCheck.reason}\n` : '') + '\n' +
        records.slice(-10).map(r => `${new Date(r.createdAt).toLocaleString()}  ${r.source} → ${r.target || '未创建'}  ${r.phase}${r.error ? `\n错误：${r.error}` : ''}`).join('\n');
    } catch (e) {
      status.textContent = '读取失败：' + (e.message || e);
    }
  }
  toggle.addEventListener('click', async () => {
    try {
      const next = await bridge().invoke('ui.toggle', {enabled: !enabled});
      enabled = next.enabled;
      await load();
    } catch (e) { status.textContent = '保存失败：' + (e.message || e); }
  });
  refresh.addEventListener('click', load);
  load();
})();
