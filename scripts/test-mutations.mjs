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
  ["历史一律接受", "ui/history.ts", "return Number.isSafeInteger(r.seq) &&", "return true || Number.isSafeInteger(r.seq) &&", "共享历史验证"],
  ["历史一律拒绝", "ui/history.ts", "return Number.isSafeInteger(r.seq) &&", "return false && Number.isSafeInteger(r.seq) &&", "共享历史验证"],
  ["隐藏未退订", "ui/live.ts", "    unsubscribe?.();", "    // mutation: 不退订", "页面生命周期"],
  ["接受过期补帧", "ui/live.ts", " || current !== generation", "", "页面生命周期"],
  ["恢复未请求历史", "ui/live.ts", "if (resuming) requestHistory();", "if (false) requestHistory();", "页面生命周期"],
  ["遗漏即时补帧", "ui/live.ts", 'void ctx.call("system.snapshot").then', 'void Promise.resolve(undefined).then', "页面生命周期"],
  ["不校验页面快照", "ui/live.ts", "const snapshot = readSystemSnapshot(raw);", "const snapshot = raw;", "页面快照校验"],
  ["补帧覆盖先到的推送", "ui/live.ts", "if (!pushed) accept(raw);", "accept(raw);", "页面快照校验"],
  ["广播空历史", "src/main.ts", 'const points = history.slice(index * 100, (index + 1) * 100);', 'const points = [];', "后台共享与收尾"],
  ["每段超过100点", "src/main.ts", '(index + 1) * 100', '(index + 1) * 200', "后台共享与收尾"],
  ["回复号未递增", "src/main.ts", 'const seq = ++historySeq;', 'const seq = 1;', "后台共享与收尾"],
  ["空历史漏发", "src/main.ts", 'Math.max(1, Math.ceil(history.length / 100))', 'Math.ceil(history.length / 100)', "后台清空历史"],
  ["后台隐藏时也广播", "src/main.ts", "if (visible > 0)", "if (true)", "后台快照按页面可见性"],
  ["后台可见时也不广播", "src/main.ts", "if (visible > 0)", "if (false)", "后台快照按页面可见性"],
  ["系统快照处理函数丢弃返回值", "src/main.ts", '() => sampler.snapshot()', "() => undefined", "后台 system.snapshot"],
  ["停用未停止采样", "src/main.ts", "    sampler.stop();", "    // mutation: 不停止", "后台共享与收尾"],
  ["丢段仍交付", "ui/history.ts", 'if (chunks.size !== total) return undefined;', 'if (false) return undefined;', "分段拼装"],
  ["完成后重复交付", "ui/history.ts", '|| complete) return undefined;', ') return undefined;', "分段拼装"],
  ["新seq未清旧段", "ui/history.ts", '      chunks = new Map();', '      // mutation: 保留旧段', "分段拼装"],
  ["接受旧seq", "ui/history.ts", 'raw.seq > seq', 'raw.seq !== seq', "分段拼装"],
  ["不执行超时回退", "ui/live.ts", 'void readCachedHistory(epoch);', 'void 0;', "历史超时"],
  ["提前超时回退", "ui/live.ts", '}, 3000);', '}, 2999);', "历史超时"],
  ["完成未清超时", "ui/live.ts", '    clearTimeout(historyTimer);', '    // mutation: 不清超时', "历史超时"],
  ["停用未保存", "src/main.ts", 'await ctx.cache.write("history", history);', '// mutation: 不保存', "后台共享与收尾"],
  ["命令启动失败时拒绝采集", "src/system/collector.ts", '}).catch(() => "");', "});", "采集命令无法启动"],
  ["macmon 查找顺序倒置", "src/system/collector.ts", "return candidates.find", "return candidates.reverse().find", "macmon 按顺序"],
  ["CPU 忽略能效核", "src/system/parsers.ts", '    eCorePct,', '    eCorePct: 0,', "computeCpuMetrics"],
  ["内存压力固定为零", "src/system/parsers.ts", "    pressurePct,", "    pressurePct: 0,", "parseMemoryMetrics"],
  ["GPU 利用率固定为零", "src/system/parsers.ts", "usagePct: clampPct(usagePct)", "usagePct: 0", "parseGpuMetrics"],
  ["电池百分比固定为零", "src/system/parsers.ts", "    percent,", "    percent: 0,", "parseDfVolumes"],
  ["快照接受越界 CPU 百分比", "src/system/snapshot.ts", "num(cpu.totalPct, 0, 100)", "num(cpu.totalPct, 0, 200)", "readSystemSnapshot"],
  ["首个订阅者不启动采样", "src/system/sampler.ts", "if (this.listeners.size === 1) this.startLoop();", "if (false) this.startLoop();", "SystemSampler：按需启停"],
  ["最后一个退订不停止采样", "src/system/sampler.ts", "this.listeners.size === 0) this.stop();", "this.listeners.size === 0) return;", "SystemSampler：按需启停"],
  ["停止时遗漏慢定时器", "src/system/sampler.ts", "clearInterval(this.slowTimer);", "// mutation: 不清慢定时器", "SystemSampler：按需启停"],
  ["并发首帧各自采样", "src/system/sampler.ts", "return this.fastPending ??= this.collector.collectFast", "return this.collector.collectFast", "SystemSampler：并发首帧"],
  ["停止时未取消在途采集", "src/system/sampler.ts", "this.scope.abort();", "// mutation: 不取消", "SystemSampler：停止时取消"],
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
