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
  ["1.6 隐藏未退订", "ui/live.ts", "    unsubscribe?.();", "    // mutation: 不退订", "页面生命周期：1.6"],
  ["旧宿主隐藏未退订", "ui/live.ts", "    unsubscribe?.();", "    // mutation: 不退订", "页面生命周期：旧宿主"],
  ["错误接受过期补帧", "ui/live.ts", "if (!stopped && visible && current === generation) receive(snapshot);", "receive(snapshot);", "页面生命周期：1.6"],
  ["恢复未请求历史", "ui/live.ts", "if (resuming) requestHistory();", "if (false) requestHistory();", "页面生命周期：1.6"],
  ["遗漏即时补帧", "ui/live.ts", "void ctx.system.snapshot().then(accept).catch(() => {});", "// mutation: 不补帧", "页面生命周期：旧宿主"],
  ["广播空历史", "src/main.ts", 'const points = history.slice(index * 100, (index + 1) * 100);', 'const points = [];', "后台共享与收尾：1.6"],
  ["每段超过100点", "src/main.ts", '(index + 1) * 100', '(index + 1) * 200', "后台共享与收尾：1.6"],
  ["回复号未递增", "src/main.ts", 'const seq = ++historySeq;', 'const seq = 1;', "后台共享与收尾：1.6"],
  ["空历史漏发", "src/main.ts", 'Math.max(1, Math.ceil(history.length / 100))', 'Math.ceil(history.length / 100)', "后台共享与收尾：1.6"],
  ["丢段仍交付", "ui/history.ts", 'if (chunks.size !== total) return undefined;', 'if (false) return undefined;', "分段拼装"],
  ["完成后重复交付", "ui/history.ts", '|| complete) return undefined;', ') return undefined;', "分段拼装"],
  ["新seq未清旧段", "ui/history.ts", '      chunks = new Map();', '      // mutation: 保留旧段', "分段拼装"],
  ["接受旧seq", "ui/history.ts", 'raw.seq > seq', 'raw.seq !== seq', "分段拼装"],
  ["不执行超时回退", "ui/live.ts", 'void readCachedHistory(epoch);', 'void 0;', "历史超时"],
  ["提前超时回退", "ui/live.ts", '}, 3000);', '}, 2999);', "历史超时"],
  ["完成未清超时", "ui/live.ts", '    clearTimeout(historyTimer);', '    // mutation: 不清超时', "历史超时"],
  ["停用未保存", "src/main.ts", 'await ctx.cache.write("history", history);', '// mutation: 不保存', "后台共享与收尾：1.6"],
  ["旧宿主未处理首帧", "src/main.ts", "handleSnapshot(initial);", "// mutation: 丢弃首帧", "后台共享与收尾：旧宿主"],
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
