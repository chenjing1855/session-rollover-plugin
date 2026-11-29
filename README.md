# Session Rollover

AiCode 插件，在供应商会话达到轮数上限并结束运行时，创建新会话并发送本地任务交接记录。续接会话以 PLAN 模式启动，需获批后才能退出规划并实施。

插件清单位于 `plugin.json`，运行时代码位于 `src/main.js`，安装包使用 `dist/main.js`。配置页位于 `pages/`。

运行测试：

```sh
node tests/config-page.test.js
node tests/test.js
node tests/provider-limit.test.js
node tests/plan-mode.test.js
node tests/stress-100.js
```
