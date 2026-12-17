import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommands } from "./main.ts";
import { type CommandContext, Monitor, type MonitorDeps } from "./monitor.ts";
import type { Exec } from "./system/collector.ts";
import { readSamplerState, samplerForCache } from "./system/state.ts";
import type { HistoryPoint, SystemSnapshot } from "./types.ts";

/** 一台假的电脑：计数器由测试往前拨，命令输出照真格式拼 */
function machine() {
  const m = { diskR: 1_000_000, diskW: 2_000_000, rx: 5_000_000, tx: 6_000_000, user: 1000, idle: 9000 };
  const calls: string[] = [];
  const exec: Exec = async (cmd, args) => {
    const name = cmd.split("/").at(-1)!;
    calls.push(name === "sysctl" ? `sysctl ${args[1]}` : name);
    switch (name) {
      case "sysctl":
        return args[1] === "vm.swapusage"
          ? "total = 0.00M  used = 0.00M  free = 0.00M"
          : "Apple M4\n6\n4\n17179869184\n";
      case "vm_stat":
        return "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100000.\nPages active: 200000.\nPages wired down: 50000.\n";
      case "memory_pressure":
        return "System-wide memory free percentage: 70%";
      case "ioreg":
        return args.includes("IOBlockStorageDriver")
          ? `"Statistics" = {"Bytes (Read)"=${m.diskR},"Bytes (Write)"=${m.diskW}}`
          : "";
      case "netstat":
        return `Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll\nen0 1500 <Link#7> 02:00:00:00:00:00 100 0 ${m.rx} 200 0 ${m.tx} 0\n`;
      case "route":
        return "   interface: en0\n";
      case "top":
        // 真的 top 要 2 秒：晚一点答，不等它的就拿不到
        await new Promise((r) => setTimeout(r, 5));
        return "PID COMMAND POWER PAGEINS\n1 kernel_task 9.5 12\nPID COMMAND POWER PAGEINS\n1 kernel_task 12.5 30\n";
      default:
        return "";
    }
  };
  const cpus = () =>
    Array.from({ length: 10 }, () => ({ user: m.user, nice: 0, sys: 0, idle: m.idle, irq: 0 }));
  return { m, calls, exec, cpus };
}

function harness(start = Date.now()) {
  const box = machine();
  const clock = { t: start };
  const timers: Array<{ fn: () => void; at: number; id: number }> = [];
  let seq = 0;
  const slept: number[] = [];
  const deps: Partial<MonitorDeps> = {
    now: () => clock.t,
    exec: () => box.exec,
    macmon: () => undefined,
    cpus: box.cpus,
    sleep: async (ms) => {
      slept.push(ms);
      clock.t += ms;
    },
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.push({ fn, at: clock.t + ms, id });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const cache = new Map<string, unknown>();
  const writes: string[] = [];
  const widgets: Array<[string, Record<string, unknown> | null]> = [];
  const emitted: SystemSnapshot[] = [];
  let settings: Record<string, unknown> = { refreshInterval: "balanced" };
  const ctx = (kind: string): CommandContext => ({
    kind,
    settings: { get: () => settings },
    cache: {
      read: async (key) => structuredClone(cache.get(key) ?? null),
      write: async (key, value) => {
        writes.push(key);
        cache.set(key, structuredClone(value));
      },
    },
    widgets: { update: async (w, v) => void widgets.push([w, v]) },
    emit: async (_topic, data) => void emitted.push(data as SystemSnapshot),
  });
  return {
    ...box,
    clock,
    deps,
    cache,
    writes,
    widgets,
    emitted,
    slept,
    ctx,
    setSettings: (next: Record<string, unknown>) => {
      settings = next;
    },
    /** 往前拨：计数器按每秒固定量涨，CPU 25% */
    advance(ms: number) {
      clock.t += ms;
      const s = ms / 1000;
      box.m.diskR += 1000 * s;
      box.m.diskW += 4000 * s;
      box.m.rx += 2000 * s;
      box.m.tx += 500 * s;
      box.m.user += 25 * s;
      box.m.idle += 75 * s;
    },
    fireTimers() {
      for (const x of timers.splice(0).filter((x) => x.at <= clock.t)) x.fn();
    },
    collections: () => box.calls.filter((c) => c === "vm_stat").length,
  };
}

const settle = () => new Promise<void>((r) => setImmediate(r));

test("跨进程：新进程从 cache 接上一次读数算速率、接着攒历史", async () => {
  const h = harness();
  const a = new Monitor(h.deps);
  const first = await a.sample(h.ctx("call"));
  assert.equal(first?.disk.readBps, 0, "第一次没有上一次读数");
  await settle();
  assert.ok(h.cache.has("sampler") && h.cache.has("history"), "新进程第一次采样就写回");

  // 进程退了；2 秒后一个全新的进程接着采
  h.advance(2000);
  h.calls.length = 0;
  const b = new Monitor(h.deps);
  const snap = await b.sample(h.ctx("call"));
  assert.ok(snap);
  assert.equal(snap.disk.readBps, 1000);
  assert.equal(snap.disk.writeBps, 4000);
  assert.equal(snap.network.rxBps, 2000);
  assert.equal(snap.network.txBps, 500);
  assert.equal(snap.cpu.userPct, 25);
  assert.equal(snap.chip, "Apple M4");
  assert.ok(!h.calls.includes("sysctl machdep.cpu.brand_string"), "芯片信息从 cache 读回，不再查");
  const history = (await b.getHistory(h.ctx("call"))) as HistoryPoint[];
  assert.deepEqual(history.map((p) => p.t), [first!.timestampMs, snap.timestampMs]);
});

test("写回节流：连续采样 15 秒内只写一次，停下 6 秒后补写最后的", async () => {
  const h = harness();
  const a = new Monitor(h.deps);
  await a.sample(h.ctx("call"));
  await settle();
  const flushes = () => h.writes.filter((k) => k === "sampler").length;
  assert.equal(flushes(), 1);
  for (let i = 0; i < 6; i++) {
    h.advance(2000);
    await a.sample(h.ctx("call"));
  }
  await settle();
  assert.equal(flushes(), 1, "12 秒内不再写");
  h.advance(4000);
  const last = await a.sample(h.ctx("call"));
  await settle();
  assert.equal(flushes(), 2, "满 15 秒写一次");
  h.advance(2000);
  const tail = await a.sample(h.ctx("call"));
  await settle();
  assert.equal(flushes(), 2);
  h.advance(6000);
  h.fireTimers();
  await settle();
  assert.equal(flushes(), 3, "停下后补写");
  const saved = h.cache.get("history") as HistoryPoint[];
  assert.equal(saved.at(-1)?.t, tail!.timestampMs);
  assert.notEqual(last, tail);
});

async function ticks(h: ReturnType<typeof harness>, mon: Monitor, seconds: number) {
  const at: number[] = [];
  for (let s = 0; s <= seconds; s++) {
    if (s > 0) h.advance(1000);
    const before = h.collections();
    await mon.sample(h.ctx("trigger"));
    if (h.collections() > before) at.push(s);
  }
  return at;
}

test("触发器每秒一次，按设置的刷新间隔跳过没到点的", async () => {
  const balanced = harness();
  assert.deepEqual(await ticks(balanced, new Monitor(balanced.deps), 10), [0, 2, 4, 6, 8, 10]);
  assert.equal(balanced.emitted.length, 6, "每采一次推给页面一次");

  const eco = harness();
  eco.setSettings({ refreshInterval: "eco" });
  assert.deepEqual(await ticks(eco, new Monitor(eco.deps), 10), [0, 5, 10]);

  const fast = harness();
  fast.setSettings({ refreshInterval: "fast" });
  const at = await ticks(fast, new Monitor(fast.deps), 12);
  assert.deepEqual(at, [0, 2, 3, 5, 6, 8, 9, 11, 12], "1 秒、2 秒交替，平均 1.5 秒");
});

test("组件内容：到点才画；没到点但改了设置，用手上这份按新设置重画、不另采", async () => {
  const h = harness();
  const mon = new Monitor(h.deps);
  await mon.sample(h.ctx("trigger"));
  assert.deepEqual(h.widgets.map(([w]) => w).sort(), ["cpu", "io", "memory", "overview"]);
  h.widgets.length = 0;
  h.advance(1000);
  await mon.sample(h.ctx("trigger"));
  assert.equal(h.widgets.length, 0);
  h.setSettings({ refreshInterval: "balanced", memoryPrimary: "used" });
  const before = h.collections();
  await mon.sample(h.ctx("trigger"));
  assert.equal(h.collections(), before);
  const overview = h.widgets.find(([w]) => w === "overview")?.[1] as { items: Array<{ label: string }> } | undefined;
  assert.ok(overview, "按新设置重画了");
  assert.equal(overview.items[2]?.label, "MEM");
  h.widgets.length = 0;
  h.setSettings({ refreshInterval: "balanced", memoryPrimary: "used", topLimit: 3 });
  await mon.sample(h.ctx("trigger"));
  assert.equal(h.widgets.length, 0, "设置变了但画出来一样：不重复交");
});

test("页面和组件同一时刻只采一份", async () => {
  const h = harness();
  const mon = new Monitor(h.deps);
  const fromTrigger = (await Promise.all([mon.sample(h.ctx("trigger")), mon.sample(h.ctx("call"))]))[1];
  assert.equal(h.collections(), 1, "同时到的两次只采一回");
  h.advance(300);
  assert.equal(await mon.sample(h.ctx("call")), fromTrigger);
  assert.equal(h.collections(), 1);
  h.advance(600);
  const next = await mon.sample(h.ctx("call"));
  assert.equal(h.collections(), 2);
  assert.notEqual(next, fromTrigger);
});

test("没人看时每分钟一次：刚采过就跳过；否则只采快的一轮、立刻写回", async () => {
  const h = harness();
  const live = new Monitor(h.deps);
  await live.sample(h.ctx("trigger"));
  h.advance(20_000);
  h.calls.length = 0;
  const idle = new Monitor(h.deps);
  await idle.record(h.ctx("trigger"));
  assert.equal(h.calls.length, 0, "20 秒前采过");
  h.advance(60_000);
  h.writes.length = 0;
  await idle.record(h.ctx("trigger"));
  assert.ok(h.calls.includes("vm_stat"));
  for (const heavy of ["ps", "df", "nettop", "top", "pmset"])
    assert.ok(!h.calls.includes(heavy), `不跑 ${heavy}`);
  assert.deepEqual(h.writes.sort(), ["history", "sampler"]);
  const history = h.cache.get("history") as HistoryPoint[];
  assert.equal(history.length, 2);
  assert.equal(history[1]!.diskR, 1000, "速率按 80 秒的跨度算");
  assert.equal(h.emitted.length, 1, "没人看时不推页面");
});

test("工具：够新的直接用；上一次读数太旧就隔 1 秒采两次；能耗榜当场等 top", async () => {
  const h = harness();
  const cmds = createCommands(new Monitor(h.deps));
  await cmds.sample!(null, h.ctx("call"));
  h.advance(2000);
  const before = h.collections();
  const o = (await cmds.system_overview!({}, h.ctx("tool"))) as { cpu: { totalPct: number } };
  assert.equal(h.collections(), before, "2 秒前的直接用");
  assert.equal(typeof o.cpu.totalPct, "number");

  h.advance(5 * 60_000);
  const cold = createCommands(new Monitor(h.deps));
  const n = h.collections();
  const fresh = (await cold.system_overview!({}, h.ctx("tool"))) as { disk: { read: string } };
  assert.equal(h.collections() - n, 2);
  assert.deepEqual(h.slept, [1000]);
  // 1 秒里计数器没动（测试的 sleep 只拨钟），所以是 0，不是 5 分钟的平均
  assert.equal(fresh.disk.read, "0 B/s");

  const top = (await cold.top_processes!({ resource: "power", limit: 3 }, h.ctx("tool"))) as {
    processes: Array<{ name: string; value: string }>;
  };
  assert.deepEqual(top.processes, [{ pid: 1, name: "kernel_task", value: "12.5" }]);
  assert.ok(h.calls.includes("top"));

  const trend = (await cold.recent_trend!({ minutes: 10 }, h.ctx("tool"))) as { samples: number; loadAvg: number[] };
  assert.ok(trend.samples >= 2);
  assert.equal(trend.loadAvg.length, 3);
});

test("cache 里的采样状态当 unknown 逐项检查，存进去读回来一样", async () => {
  assert.deepEqual(readSamplerState(null), {});
  assert.deepEqual(readSamplerState({ v: 99, static: { chip: "M4", eCores: 4, pCores: 6, memBytes: 1 } }), {});
  const broken = readSamplerState({
    v: 1,
    static: { chip: "M4", eCores: 4, pCores: 6, memBytes: 1 },
    readings: { at: 1, cpus: [{ user: "x", nice: 0, sys: 0, idle: 0, irq: 0 }],
      disk: { readBytes: 1, writeBytes: 1 }, net: { rxBytes: 1, txBytes: 1, iface: "en0" } },
    nettop: { at: 1, totals: { a: [1, 2], b: [1], c: "x" } },
    snapshot: { timestampMs: "bad" },
  });
  assert.deepEqual(broken, {
    static: { chip: "M4", eCores: 4, pCores: 6, memBytes: 1 },
    nettop: { at: 1, totals: { a: [1, 2] } },
  });

  const h = harness();
  const mon = new Monitor(h.deps);
  await mon.sample(h.ctx("call"));
  await settle();
  const saved = h.cache.get("sampler");
  const back = readSamplerState(saved);
  assert.ok(back.static && back.readings && back.slow && back.nettop && back.snapshot);
  assert.deepEqual(samplerForCache(back), saved);
});
