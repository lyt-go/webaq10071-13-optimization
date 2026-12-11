# 加载时序图

登记页面加载时序剖面，记录首次加载至交互就绪的完整资源序列。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 加载序列 | `timeline` | 加载序列 | 页面路径、起始时刻、就绪时刻 |
| DNS解析 | `dns` | DNS解析 | 解析域名、解析耗时、返回地址 |
| TCP连接 | `tcp` | TCP连接 | 目标地址、握手耗时、复用标记 |
| TLS握手 | `ssl` | TLS握手 | 证书域名、协议版本、握手耗时 |
| 首字节时间 | `ttfb` | 首字节时间 | 请求URL、TTFB毫秒、服务响应 |
| 首次绘制 | `fcp` | 首次绘制 | 绘制元素、绘制时刻、屏幕占比 |
| 最大绘制 | `lcp` | 最大绘制 | 元素标签、呈现时刻、加载来源 |
| 首次输入 | `fid` | 首次输入 | 事件类型、输入延迟、处理耗时 |
| 交互就绪 | `tti` | 交互就绪 | 就绪时刻、长任务数、阻塞因素 |
| 慢资源 | `slow` | 慢资源 | 资源路径、加载耗时、阻塞影响 |
| 加载优先级 | `priority` | 加载优先级 | 资源路径、请求优先级、获取次序 |
| 阻塞清单 | `block` | 阻塞清单 | 阻塞资源、阻塞类型、阻塞时长 |
| 渲染阶段 | `render` | 渲染阶段 | 阶段名称、开始时刻、结束时刻 |
| 内存回收 | `gc` | 内存回收 | 回收类型、回收时刻、释放体积 |
| 事件处理 | `event` | 事件处理 | 事件类型、捕获时间、处理耗时 |
| 聚合分析 | `summary` | 聚合分析 | 页面路径、采样次数、中位耗时 |
| 阈值监控 | `threshold` | 阈值监控 | 指标名称、预设阈值、达标判定 |
| 导出报告 | `export` | 导出报告 | 报告格式、覆盖日期、生成时刻 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `load-timeline:entries` 这一项，或调用 `resetModule(模块)`。

## 批量提交确认

「批量提交确认」不是一次性同步循环：`startBatchRun` 把候选记录切成小片，
逐个分片处理并在分片之间让出主线程，页面在批处理期间始终能响应输入。

- **取消**：只冻结「尚未确认」的范围。取消后立刻停止追加受理，已在取消前落盘的
  编号仍算受理；之后迟到的分片不会再增加这份受理范围。
- **回执**：每批生成一份 `BatchReceipt`，记录批开始时各编号的状态快照、受理集合、
  未受理原因和数据版本号，写在 `load-timeline:batch-receipts`，刷新后仍能核对。
- **核对编号**：在回执面板输入编号，会明确回答它是否在原批受理、受理时的状态，
  以及当前列表状态是否已与回执版本不同。跨标签页修改（例如在另一个标签办理同一条）
  不会让回执的受理范围悄悄变大。
- **下载回执**：「下载回执受理范围」导出的 CSV 只含本批实际受理的编号，状态取自
  回执冻结值，与面板上的受理范围一致。已生效的记录可在运营概览的「导出CSV」里
  跨模块核验；未受理的记录保留原状态和操作资格。

数据层在 `frontend/src/data/local-store.ts` 维护 `load-timeline:revision` 版本号，
批处理每个分片都核对版本，发现别的标签页写入就作废本片重算，避免覆盖对方改动。

