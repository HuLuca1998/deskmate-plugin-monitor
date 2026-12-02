import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatBytes,
  formatRate,
  formatTemp,
  formatUptime,
  normalizeSpark,
  readMonitorSettings,
  toneForPct,
  toneForPressure,
} from "./format.ts";

test("readMonitorSettings：合法保留，非法退回默认", () => {
  assert.deepEqual(readMonitorSettings(undefined), {
    refreshIntervalMs: 2000,
    tempUnit: "celsius",
    netUnit: "bytes",
    memoryPrimary: "pressure",
    historyWindowSec: 180,
    topLimit: 6,
  });
  assert.deepEqual(
    readMonitorSettings({
      refreshInterval: "5000",
      tempUnit: "fahrenheit",
      netUnit: "bits",
      memoryPrimary: "used",
      historyWindow: "600",
      topLimit: 8,
    }),
    {
      refreshIntervalMs: 5000,
      tempUnit: "fahrenheit",
      netUnit: "bits",
      memoryPrimary: "used",
      historyWindowSec: 600,
      topLimit: 8,
    },
  );
  assert.equal(readMonitorSettings({ topLimit: 99 }).topLimit, 6);
});

test("格式化函数：字节、速率、温度、开机时间与归一化序列", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatRate(2048, "bytes"), "2.0 KB/s");
  assert.equal(formatRate(125_000, "bits"), "1.0 Mbps");
  assert.equal(formatTemp(70, "celsius"), "70°");
  assert.equal(formatTemp(100, "fahrenheit"), "212°F");
  assert.equal(formatTemp(undefined), "—");
  assert.equal(formatUptime(7 * 86400 + 4 * 3600), "7 天 4 小时");
  assert.equal(toneForPct(90), "danger");
  assert.equal(toneForPct(70), "warn");
  assert.equal(toneForPct(30), "accent");
  assert.equal(toneForPressure("critical"), "danger");
  assert.deepEqual(normalizeSpark([0, 50, 100], 100, 3), [0, 0.5, 1]);
});
