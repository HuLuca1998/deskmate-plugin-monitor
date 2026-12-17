# deskmate-plugin-monitor

Deskmate 的系统资源监控插件（对标 iStat Menus），无需 `sudo` 权限，全部形态内嵌于 Deskmate：

- **菜单仪表盘**：CPU 用户/系统双色历史图 + 能效/性能单核圆环、内存压力与四色细分环、GPU 四环、磁盘双向读写与卷空间、网络双向速率与本机 IP、电池/电源与功耗，以及 **CPU / 内存 / 网络 / 磁盘 / 能耗五大资源占用 Top 榜**。
- **首页 & 灵动岛组件**：系统总览、处理器、内存与压力、网络与磁盘四款多尺寸可缩放组件，支持 `4×1` 放灵动岛常驻顶行。
- **双尺寸桌面浮窗**：紧凑圆环浮窗（`360×156`）与双栏完整监控面板（`700×440`）一键切换。
- **配置与缓存隔离**：根目录 `setting.json` 安装时自动落盘至 `~/.deskmate/plugins/state/monitor/setting.json`；历史趋势序列缓存在隔离目录 `~/.deskmate/cache/plugins/monitor/`（经 `ctx.cache`），支持在设置中一键清空。

- **给 agent 的工具（MCP）**：写在清单的 `tools` 里，经 Deskmate 的 MCP 集中管理器交给 agent。三个都是只看：
  - `system_overview` 系统总览：CPU、内存压力、GPU、磁盘与网络速率、电池；
  - `top_processes` 资源占用 Top 榜：按 cpu / memory / network / disk / power 排；
  - `recent_trend` 最近走势：最近 1～10 分钟 CPU、内存压力、GPU 的平均与峰值，外加系统的 1 / 5 / 15 分钟负载。
  主人在 Deskmate 的 MCP 页面里开关、决定调用前要不要问。

## 接口版本与怎么跑

需要 Deskmate **插件接口 3.0**（`engines.deskmate: ^3.0`，adr-034）：插件没有常驻进程，`dist/main.js` 导出一组命令，有调用时宿主才起进程，闲 30 秒就退。

| 命令 | 谁调 | 做什么 |
| --- | --- | --- |
| `sample` | 组件露着时的触发器（每秒一次）；页面看得见时自己每 1.5 秒调 | 触发器按设置的刷新间隔跳过没到点的（2 秒、5 秒档准点；1.5 秒档按 1、2 秒交替）；页面和组件 0.75 秒内各要一份时复用同一份。采到新的就更新四个组件、推 `system.snapshot` 给开着的页面 |
| `record` | 没人看时的触发器（每分钟一次） | 最近 45 秒采过就跳过；否则只采快的一轮（不跑 ps / nettop / top / macmon），追加一点历史给 `recent_trend` |
| `history` | 页面打开、重新露出来时 | 回攒下的整段历史 |
| 三个工具 | agent | 5 秒内的快照直接用；上一次读数比 10 秒旧就隔 1 秒采两次（速率才准）；能耗 / 换页榜当场等 `top`（约 2 秒） |

- 算速率要的上一次读数、最多 400 点的历史放 `ctx.cache`（键 `sampler`、`history`）；保温中的进程里有一份内存副本当快路，连续采样时最多 15 秒写回一次、停下 6 秒后补写最后一次。新进程从 cache 读回来照样算得对。
- 没人看时历史是一分钟一个点，有人看时是秒级的点。
- 能耗 / 换页榜（`top -l 2`，约 2 秒）和 macmon 在组件、页面露着时于后台各跑一次就退，结果拼进下一份快照。

## 权限说明

- `tools: true`：给 agent 提供上面三个只看的工具。

插件的命令在 macOS 上读取本机系统指标和进程占用。可选的 `macmon` 补充 Apple Silicon 温度、主频和功耗数据：不再常驻，每次 `macmon pipe -s 1 -i 1000` 采一次就退，只在组件、页面露着或 `system_overview` 要时跑（需要支持 `-s` 的 macmon；老版本会直接报错退出，温度、功耗留空）。查找顺序为 `DESKMATE_MACMON`、`~/.deskmate/bin/macmon`、`~/.deskmate-dev/bin/macmon`、`/opt/homebrew/bin/macmon`、`/usr/local/bin/macmon` 和 `PATH`。缺少 `macmon` 时，其余指标继续采集。

## 开发与构建

```bash
npm test
npm run build                    # dist/ 要提交
node scripts/test-mutations.mjs  # 改坏被测代码，测试必须变红
```
