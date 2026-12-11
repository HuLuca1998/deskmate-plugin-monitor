import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeCpuMetrics,
  friendlyProcessName,
  parseBatteryMetrics,
  parseDfVolumes,
  parseDiskTotals,
  parseGpuMetrics,
  parseMacmonLine,
  parseMemoryMetrics,
  parseNetstatTotals,
  parseNettop,
  parsePsTop,
  parseTopPowerAndDisk,
} from "./parsers.ts";

test("computeCpuMetrics：按相邻两次采样计算用户/系统/单核与 E-P 核均值", () => {
  const prev = [
    { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 },
    { user: 200, nice: 0, sys: 100, idle: 700, irq: 0 },
    { user: 100, nice: 0, sys: 20, idle: 880, irq: 0 },
  ];
  const next = [
    { user: 160, nice: 0, sys: 70, idle: 870, irq: 0 }, // e-core 0: 80/100 = 80%
    { user: 220, nice: 0, sys: 110, idle: 770, irq: 0 }, // p-core 1: 30/100 = 30%
    { user: 110, nice: 0, sys: 20, idle: 970, irq: 0 }, // p-core 2: 10/100 = 10%
  ];
  const cpu = computeCpuMetrics(prev, next, 1, 2);
  assert.equal(cpu.eCoreCount, 1);
  assert.equal(cpu.pCoreCount, 2);
  assert.equal(cpu.eCorePct, 80);
  assert.equal(cpu.pCorePct, 20);
  assert.equal(cpu.totalPct, 40);
  assert.equal(cpu.userPct, 30);
  assert.equal(cpu.systemPct, 10);
  assert.equal(cpu.cores[0]?.kind, "e");
  assert.equal(cpu.cores[1]?.kind, "p");
});

test("parseMemoryMetrics：解析 vm_stat、memory_pressure 与 swap", () => {
  const vm = `
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages wired down: 300000.
Pages occupied by compressor: 200000.
Pages purgeable: 50000.
Anonymous pages: 1550000.
`;
  const press = "System-wide memory free percentage: 83%";
  const swap = "total = 1024.00M  used = 128.00M  free = 896.00M";
  const m = parseMemoryMetrics(vm, press, 64 * 1024 ** 3, swap);
  assert.equal(m.pressurePct, 17);
  assert.equal(m.pressureLevel, "normal");
  assert.equal(m.wiredBytes, 300000 * 16384);
  assert.equal(m.compressedBytes, 200000 * 16384);
  assert.equal(m.appBytes, 1500000 * 16384);
  assert.equal(m.swapUsedBytes, 128 * 1024 ** 2);
});

test("parseGpuMetrics 与 parseDiskTotals 与 parseNetstatTotals", () => {
  const gpuText = `"PerformanceStatistics" = {"Alloc system memory"=4608098304,"Tiler Utilization %"=24,"Renderer Utilization %"=45,"Device Utilization %"=50,"In use system memory"=1526792192}`;
  const gpu = parseGpuMetrics(gpuText, 64 * 1024 ** 3);
  assert.equal(gpu.available, true);
  assert.equal(gpu.usagePct, 50);
  assert.equal(gpu.rendererPct, 45);
  assert.equal(gpu.memoryUsedBytes, 1526792192);
  assert.equal(gpu.memoryPct, 33.1);

  const diskText = `
  "Statistics" = {"Bytes (Read)"=1000,"Bytes (Write)"=2000}
  "Statistics" = {"Bytes (Read)"=500,"Bytes (Write)"=300}
`;
  assert.deepEqual(parseDiskTotals(diskText), {
    readBytes: 1500,
    writeBytes: 2300,
  });

  const netText = `
Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
en0        1500  <Link#7>    02:00:00:00:00:00 100     0 123456 200     0 654321     0
`;
  assert.deepEqual(parseNetstatTotals(netText, "en0"), {
    rxBytes: 123456,
    txBytes: 654321,
  });
});

test("parseDfVolumes、parseBatteryMetrics 与各资源 Top 榜解析", () => {
  const df = `
Filesystem 1024-blocks Used Available Capacity Mounted on
/dev/disk3s1s1 482797652 13439076 104245628 12% /
/dev/disk3s5 482797652 353988072 104245628 78% /System/Volumes/Data
/dev/disk3s3 482797652 1000000 104245628 78% /Volumes/Recovery
/dev/disk3s4 482797652 1000000 104245628 78% /Volumes/Preboot
/dev/disk4s1 1000000 400000 600000 40% /Volumes/Backup
`;
  const vols = parseDfVolumes(df);
  assert.equal(vols.length, 2);
  assert.equal(vols[0]?.name, "Macintosh HD");
  assert.equal(vols[1]?.name, "Backup");

  const batt = parseBatteryMetrics(
    "Now drawing from 'Battery Power'\n -InternalBattery-0 82%; discharging; 5:30 remaining",
    `"CycleCount" = 64\n"AppleRawMaxCapacity" = 4800\n"DesignCapacity" = 5000\n"Temperature" = 30315`,
  );
  assert.equal(batt.present, true);
  assert.equal(batt.percent, 82);
  assert.equal(batt.timeRemainingMin, 330);
  assert.equal(batt.cycleCount, 64);
  assert.equal(batt.healthPct, 96);

  assert.equal(
    friendlyProcessName("/Applications/Docker.app/Contents/MacOS/Docker"),
    "Docker",
  );

  const ps = `
22382 100.0 1082000 /Users/luca/.nvm/versions/node/v25.6.1/bin/node
  435  40.8  506128 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer
`;
  const top = parsePsTop(ps, 5, 12);
  assert.equal(top.cpu[0]?.name, "node");
  assert.equal(top.cpu[0]?.value, 8.3);
  assert.equal(top.memory[0]?.value, 1082000 * 1024);

  const net1 = parseNettop(
    ",bytes_in,bytes_out,\nmDNSResponder.476,1000,500,\nnode.22,5000,2000,\n",
    new Map(),
    0,
  );
  const net2 = parseNettop(
    ",bytes_in,bytes_out,\nmDNSResponder.476,2000,1500,\nnode.22,5000,2000,\n",
    net1.totals,
    2,
  );
  assert.equal(net2.top[0]?.name, "mDNSResponder");
  assert.equal(net2.top[0]?.value, 1000);

  const topOut = `
PID    COMMAND          POWER PAGEINS
1      launchd          0.0   10
PID    COMMAND          POWER PAGEINS
22382  node             83.4  89
435    WindowServer     48.6  5260
`;
  const pd = parseTopPowerAndDisk(topOut);
  assert.equal(pd.power[0]?.name, "node");
  assert.equal(pd.power[0]?.value, 83.4);
  assert.equal(pd.disk[0]?.name, "WindowServer");
  assert.equal(pd.disk[0]?.value, 5260);

  const mm = parseMacmonLine(
    JSON.stringify({
      temp: { cpu_temp_avg: 62.34, gpu_temp_avg: 58.12 },
      pcpu_usage: [3210, 0.4],
      gpu_usage: [650, 0.2],
      cpu_power: 8.45,
      gpu_power: 2.12,
      all_power: 15.67,
    }),
  );
  assert.deepEqual(mm, {
    cpuTempC: 62.3,
    gpuTempC: 58.1,
    cpuFreqGhz: 3.21,
    gpuFreqGhz: 0.65,
    cpuPowerW: 8.5,
    gpuPowerW: 2.1,
    totalPowerW: 15.7,
  });
});
