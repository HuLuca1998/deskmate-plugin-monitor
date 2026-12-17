import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  composeSnapshot,
  execWith,
  findMacmon,
  measureFast,
  measureMacmon,
  measurePower,
  measureSlow,
  readStatic,
  usablePrev,
} from "./collector.ts";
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
    const exec = execWith();
    const now = Date.now();
    let snap: ReturnType<typeof composeSnapshot> | undefined;
    await assert.doesNotReject(async () => {
      const info = await readStatic(exec);
      const { slow, nettop } = await measureSlow(exec, info, undefined, now);
      const { fast } = await measureFast(exec, info, undefined, now);
      const power = await measurePower(exec, () => now);
      assert.deepEqual(nettop.totals, {});
      assert.equal(await measureMacmon(exec, "/nowhere/macmon", () => now), undefined);
      snap = composeSnapshot(info, fast, slow, power, undefined);
    });
    assert.ok(snap && readSystemSnapshot(snap));
    assert.equal(snap.gpu.available, false);
    assert.equal(snap.cpu.tempC, undefined);
    assert.deepEqual(snap.top, { cpu: [], memory: [], network: [], disk: [], power: [] });
  } finally {
    execFile.mock.restore();
    syncBuiltinESMExports();
  }
});

test("上一次读数：开机前的、不比现在早的、核数变了的都不拿来相减", () => {
  const prev = { at: 1000, cpus: [{ user: 1, nice: 0, sys: 1, idle: 1, irq: 0 }],
    disk: { readBytes: 0, writeBytes: 0 }, net: { rxBytes: 0, txBytes: 0, iface: "en0" } };
  assert.equal(usablePrev(prev, 2000, 1, 500), prev);
  assert.equal(usablePrev(prev, 2000, 1, 1500), undefined, "重启过");
  assert.equal(usablePrev(prev, 1000, 1, 0), undefined, "时间没往前走");
  assert.equal(usablePrev(prev, 2000, 2, 0), undefined, "核数变了");
  assert.equal(usablePrev(undefined, 2000, 1, 0), undefined);
});
