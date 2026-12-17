import fs from "node:fs";
import { spawnSync } from "node:child_process";

const baseline = spawnSync(process.execPath, ["--test", "src/**/*.test.ts"], { encoding: "utf8" });
if (baseline.status !== 0) {
  console.error(baseline.stdout, baseline.stderr);
  throw new Error("基础测试未通过，不能执行变异验证");
}
console.log("PASS 变异前基础测试");

// 每次只改一处，限定运行被测案例；无论测试结果如何都还原源码。
const mutations = [
  // 采样调度（src/monitor.ts）：跨进程、按设置跳过、复用、写回节流、每分钟那次、工具
  ["新进程不从 cache 读回读数", "src/monitor.ts", "this.s = readSamplerState(raw);", "this.s = readSamplerState(null);", "跨进程"],
  ["新进程不从 cache 读回历史", "src/monitor.ts", "this.history = restoreHistory(hist, this.d.now());", "this.history = [];", "跨进程"],
  ["速率不和上一次读数相减", "src/system/collector.ts", "readBps: prev ? perSec(disk.readBytes, prev.disk.readBytes, sec) : 0,", "readBps: 0,", "跨进程"],
  ["写回不节流", "src/monitor.ts", "if (this.d.now() - this.flushedAt >= FLUSH_EVERY_MS) {", "if (true) {", "写回节流"],
  ["停下后不补写", "src/monitor.ts", "}, FLUSH_TRAIL_MS);", "}, FLUSH_TRAIL_MS * 100);", "写回节流"],
  ["触发器不按设置跳过", "src/monitor.ts", "if (now < base - DUE_SLACK_MS) return false;", "if (false) return false;", "触发器每秒一次"],
  ["到点后不排下一次", "src/monitor.ts", "this.nextDueAt = now - base >= interval ? now + interval : base + interval;", "this.nextDueAt = now;", "触发器每秒一次"],
  ["改了设置不重画", "src/monitor.ts", "if (key !== this.widgetsKey && this.s.snapshot)", "if (false)", "组件内容"],
  ["同样的组件内容重复交", "src/monitor.ts", "if (this.widgetJson.get(id) === json) return;", "", "组件内容"],
  ["同一时刻不复用", "src/monitor.ts", "now - last.timestampMs < REUSE_MS", "now - last.timestampMs < 0", "同一时刻只采一份"],
  ["并发调用不排队", "src/monitor.ts", "const run = this.queue.then(fn, fn);", "const run = fn();", "同一时刻只采一份"],
  ["每分钟那次不跳过", "src/monitor.ts", "if (at !== undefined && at <= now && now - at < RECORD_SKIP_MS) return null;", "", "没人看时每分钟"],
  ["每分钟那次跑重的", "src/monitor.ts", "await this.collect(ctx, LIGHT);", "await this.collect(ctx, LIVE);", "没人看时每分钟"],
  ["工具不复用够新的", "src/monitor.ts", "if (ready) return ready;", "", "工具"],
  ["工具读数太旧也只采一次", "src/monitor.ts", "if (stale) {", "if (false) {", "工具"],
  ["工具不等能耗榜", "src/monitor.ts", "waits.push(this.startPower(ctx, true));", "void this.startPower(ctx, true);", "工具"],
  ["状态校验放过坏的 CPU 读数", "src/system/state.ts", "if (!c || ![c.user, c.nice, c.sys, c.idle, c.irq].every(fin)) return undefined;", "if (!c) return undefined;", "cache 里的采样状态"],
  ["状态不认版本号", "src/system/state.ts", "if (!r || r.v !== VERSION) return {};", "if (!r) return {};", "cache 里的采样状态"],
  ["重启前的读数也相减", "src/system/collector.ts", "prev.at < bootAt", "prev.at < 0", "上一次读数"],
  ["命令启动失败时拒绝采集", "src/system/collector.ts", "      } catch {\n        resolve(\"\");\n      }", "      } catch (err) {\n        throw err;\n      }", "采集命令无法启动"],
  ["macmon 查找顺序倒置", "src/system/collector.ts", "return candidates.find", "return candidates.reverse().find", "macmon 按顺序"],
  // 页面（ui/live.ts、ui/history.ts）
  ["藏起来不停", "ui/live.ts", "!stopped && visible === true && gen === generation", "!stopped && gen === generation", "页面看得见时"],
  ["推来的不重新计时", "ui/live.ts", "    receive(snapshot);\n    schedule();", "    receive(snapshot);", "页面看得见时"],
  ["收旧快照", "ui/live.ts", "if (!snapshot || snapshot.timestampMs <= lastTs) return;", "if (!snapshot) return;", "页面看得见时"],
  ["不校验页面快照", "ui/live.ts", "const snapshot = readSystemSnapshot(raw);", "const snapshot = raw as Snapshot | undefined;", "页面看得见时"],
  ["露出来不要历史", "ui/live.ts", "    loadHistory(gen);\n    poll(gen);", "    poll(gen);", "页面看得见时"],
  ["出错后不再要", "ui/live.ts", "    schedule();\n    void ctx.call", "    void ctx.call", "命令出错"],
  ["一开始藏着也调", "ui/live.ts", "    if (!next) return;\n    loadHistory", "    loadHistory", "一开始藏着"],
  ["历史乱序也收", "ui/history.ts", "return list.every((p, i) => i === 0 || p.t >= list[i - 1]!.t) ? list : undefined;", "return list;", "历史："],
  ["合并时重复", "ui/history.ts", "local.filter((p) => p.t > last)", "local", "历史："],
  // 解析
  ["CPU 忽略能效核", "src/system/parsers.ts", '    eCorePct,', '    eCorePct: 0,', "computeCpuMetrics"],
  ["内存压力固定为零", "src/system/parsers.ts", "    pressurePct,", "    pressurePct: 0,", "parseMemoryMetrics"],
  ["GPU 利用率固定为零", "src/system/parsers.ts", "usagePct: clampPct(usagePct)", "usagePct: 0", "parseGpuMetrics"],
  ["电池百分比固定为零", "src/system/parsers.ts", "    percent,", "    percent: 0,", "parseDfVolumes"],
  ["快照接受越界 CPU 百分比", "src/system/snapshot.ts", "num(cpu.totalPct, 0, 100)", "num(cpu.totalPct, 0, 200)", "readSystemSnapshot"],
];
let failed = false;
for (const [label, file, before, after, pattern] of mutations) {
  const source = fs.readFileSync(file, "utf8");
  if (!source.includes(before)) throw new Error(`变异目标不存在：${label}`);
  try {
    fs.writeFileSync(file, source.replace(before, after));
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap",
      `--test-name-pattern=${pattern}`, "src/**/*.test.ts"], { encoding: "utf8" });
    const detected = result.status !== 0 && result.stdout.includes("ERR_ASSERTION");
    console.log(`${detected ? "PASS" : "FAIL"} ${label}：${detected ? "测试按预期变红" : "未得到预期断言失败"}`);
    if (!detected) { failed = true; console.log(result.stdout, result.stderr); }
  } finally {
    fs.writeFileSync(file, source);
  }
}
if (failed) process.exitCode = 1;
