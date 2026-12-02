# deskmate-plugin-monitor

Deskmate 的系统资源监控插件（对标 iStat Menus），无需 `sudo` 权限，全部形态内嵌于 Deskmate：

- **菜单仪表盘**：CPU 用户/系统双色历史图 + 能效/性能单核圆环、内存压力与四色细分环、GPU 四环、磁盘双向读写与卷空间、网络双向速率与本机 IP、电池/电源与功耗，以及 **CPU / 内存 / 网络 / 磁盘 / 能耗五大资源占用 Top 榜**。
- **首页 & 灵动岛组件**：系统总览、处理器、内存与压力、网络与磁盘四款多尺寸可缩放组件，支持 `4×1` 放灵动岛常驻顶行。
- **双尺寸桌面浮窗**：紧凑圆环浮窗（`360×156`）与双栏完整监控面板（`700×440`）一键切换。
- **配置与缓存隔离**：根目录 `setting.json` 安装时自动落盘至 `~/.deskmate/plugins/state/monitor/setting.json`；历史趋势序列缓存在隔离目录 `~/.deskmate/cache/plugins/monitor/`（经 `ctx.cache`），支持在设置中一键清空。

## 权限说明

- `systemMonitor: true`：仅只读获取宿主采集的系统资源与进程占用快照；不申请网络地址权限、不申请媒体权限、不做宠物联动。

## 开发与构建

```bash
npm test
npm run build
```
