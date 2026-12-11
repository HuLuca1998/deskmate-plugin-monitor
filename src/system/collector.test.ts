import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { findMacmon, MacSystemCollector } from "./collector.ts";
import { readSystemSnapshot } from "./snapshot.ts";

test("macmon 按顺序取第一个可执行文件，全部缺失时降级", () => {
  const home = "/home/test";
  const env = { DESKMATE_MACMON: "/custom/macmon", PATH: ["/one/bin", "/two/bin"].join(path.delimiter) };
  const order = [
    "/custom/macmon",
    "/home/test/.deskmate/bin/macmon",
    "/home/test/.deskmate-dev/bin/macmon",
    "/opt/homebrew/bin/macmon",
    "/usr/local/bin/macmon",
    "/one/bin/macmon",
    "/two/bin/macmon",
  ];
  for (const [index, selected] of order.entries()) {
    const available = new Set(order.slice(index));
    assert.equal(findMacmon(env, home, (file) => available.has(file)), selected);
  }
  assert.equal(findMacmon(env, home, () => false), undefined);
});

test("采集命令无法启动时仍返回合法快照", async (t) => {
  const execFile = t.mock.method(childProcess, "execFile", () => {
    throw new Error("spawn EPERM");
  });
  t.mock.method(os, "uptime", () => 100);
  syncBuiltinESMExports();
  try {
    const collector = new MacSystemCollector();
    const { signal } = new AbortController();
    await assert.doesNotReject(collector.collectSlow(signal));
    const snap = await collector.collectFast(signal);
    assert.ok(readSystemSnapshot(snap));
    assert.equal(snap.gpu.available, false);
    assert.equal(snap.cpu.tempC, undefined);
    assert.deepEqual(snap.top, { cpu: [], memory: [], network: [], disk: [], power: [] });
  } finally {
    execFile.mock.restore();
    syncBuiltinESMExports();
  }
});
