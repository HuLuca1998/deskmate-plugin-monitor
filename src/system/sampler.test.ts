import assert from "node:assert/strict";
import { test } from "node:test";
import type { SystemSnapshot } from "./snapshot.ts";
import { type SystemCollectorLike, SystemSampler } from "./sampler.ts";

function fakeSnapshot(ts: number): SystemSnapshot {
  return {
    timestampMs: ts,
    uptimeSeconds: 100,
    chip: "Apple M4 Pro",
    loadAvg: [1, 1, 1],
    cpu: {
      totalPct: 20,
      userPct: 15,
      systemPct: 5,
      idlePct: 80,
      eCorePct: 30,
      pCorePct: 15,
      eCoreCount: 4,
      pCoreCount: 8,
      cores: [],
    },
    memory: {
      totalBytes: 100,
      usedBytes: 50,
      appBytes: 30,
      wiredBytes: 10,
      compressedBytes: 10,
      freeBytes: 50,
      swapUsedBytes: 0,
      swapTotalBytes: 0,
      pressurePct: 20,
      pressureLevel: "normal",
    },
    gpu: { available: true, usagePct: 10 },
    disk: { readBps: 0, writeBps: 0, volumes: [] },
    network: {
      rxBps: 0,
      txBps: 0,
      interfaceName: "en0",
      rxTotalBytes: 0,
      txTotalBytes: 0,
    },
    battery: { present: false, percent: 100, charging: false, pluggedIn: true },
    top: { cpu: [], memory: [], network: [], disk: [], power: [] },
  };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("SystemSampler：按需启停，零订阅停止 macmon 与定时采集", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const clear = t.mock.method(globalThis, "clearInterval");
  let started = 0;
  let stopped = 0;
  let fastCalls = 0;
  let slowCalls = 0;
  const collector: SystemCollectorLike = {
    startMacmon: () => {
      started += 1;
    },
    stopMacmon: () => {
      stopped += 1;
    },
    collectFast: async () => {
      fastCalls += 1;
      return fakeSnapshot(Date.now());
    },
    collectSlow: async () => {
      slowCalls += 1;
    },
  };
  const service = new SystemSampler(collector);
  assert.equal(started, 0);
  t.mock.timers.tick(5000);
  assert.deepEqual([fastCalls, slowCalls], [0, 0]);

  const got: SystemSnapshot[] = [];
  const unsub1 = service.subscribe((s) => got.push(s));
  const unsub2 = service.subscribe((s) => got.push(s));
  assert.equal(started, 1, "只启动一次采集循环");
  await tick();
  assert.deepEqual([fastCalls, slowCalls, got.length], [1, 1, 2]);
  t.mock.timers.tick(1500);
  await tick();
  assert.equal(fastCalls, 2);
  t.mock.timers.tick(3500);
  await tick();
  assert.equal(slowCalls, 2);

  unsub1();
  assert.equal(stopped, 0, "还有第二个订阅者时不停");
  unsub2();
  assert.equal(stopped, 1, "最后一个订阅者断开立刻停止");
  assert.equal(clear.mock.callCount(), 2);
  const counts = [fastCalls, slowCalls, got.length];
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual([fastCalls, slowCalls, got.length], counts);
});

test("SystemSampler：并发首帧共用采样并缓存最新值", async () => {
  let fastCalls = 0;
  let slowCalls = 0;
  const first = fakeSnapshot(1);
  const sampler = new SystemSampler({
    startMacmon: () => assert.fail("单次采样不启动 macmon"),
    stopMacmon: () => {},
    collectFast: async () => { fastCalls++; return first; },
    collectSlow: async () => { slowCalls++; },
  });
  assert.deepEqual(await Promise.all([sampler.snapshot(), sampler.snapshot()]), [first, first]);
  assert.equal(await sampler.snapshot(), first, "页面即使间隔长也回最新一份");
  assert.deepEqual([fastCalls, slowCalls], [1, 1]);
  await sampler.snapshot(5000);
  assert.equal(fastCalls, 2, "工具请求可刷新过期快照");
});

test("SystemSampler：停止时取消正在采集的快照", async () => {
  let signal: AbortSignal | undefined;
  let finish: (snapshot: SystemSnapshot) => void = () => {};
  const sampler = new SystemSampler({
    startMacmon: () => {},
    stopMacmon: () => {},
    collectSlow: async () => {},
    collectFast: (active) => {
      signal = active;
      return new Promise((resolve) => { finish = resolve; });
    },
  });
  const pending = sampler.snapshot();
  await tick();
  sampler.stop();
  assert.equal(signal?.aborted, true);
  finish(fakeSnapshot(1));
  await assert.rejects(pending, { name: "AbortError" });
});
