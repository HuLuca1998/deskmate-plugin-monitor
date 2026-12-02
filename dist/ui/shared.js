export const TOP_TABS = [
    {
        id: "cpu",
        label: "CPU"
    },
    {
        id: "memory",
        label: "内存"
    },
    {
        id: "network",
        label: "网络"
    },
    {
        id: "disk",
        label: "磁盘"
    },
    {
        id: "power",
        label: "能耗"
    }
];
export function parseSettings(raw) {
    const r = raw ?? {};
    const winMap = {
        m1: 60,
        m3: 180,
        m10: 600,
        "60": 60,
        "180": 180,
        "600": 600
    };
    const top = Number(r.topLimit);
    return {
        tempUnit: r.tempUnit === "fahrenheit" ? "fahrenheit" : "celsius",
        netUnit: r.netUnit === "bits" ? "bits" : "bytes",
        memoryPrimary: r.memoryPrimary === "used" ? "used" : "pressure",
        historyWindowSec: winMap[String(r.historyWindow)] ?? 180,
        topLimit: Number.isInteger(top) && top >= 3 && top <= 8 ? top : 6
    };
}
export function esc(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
export function fmtBytes(bytes, decimals = 1) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = [
        "B",
        "KB",
        "MB",
        "GB",
        "TB"
    ];
    let v = bytes;
    let i = 0;
    while(v >= 1024 && i < units.length - 1){
        v /= 1024;
        i += 1;
    }
    const d = i === 0 ? 0 : v >= 100 ? 0 : decimals;
    return `${v.toFixed(d)} ${units[i]}`;
}
export function fmtRate(bps, unit = "bytes") {
    const safe = Number.isFinite(bps) && bps > 0 ? bps : 0;
    if (unit === "bits") {
        const bits = safe * 8;
        const units = [
            "bps",
            "Kbps",
            "Mbps",
            "Gbps"
        ];
        let v = bits;
        let i = 0;
        while(v >= 1000 && i < units.length - 1){
            v /= 1000;
            i += 1;
        }
        const d = i === 0 || v >= 100 ? 0 : v >= 10 ? 0 : 1;
        return `${v.toFixed(d)} ${units[i]}`;
    }
    const units = [
        "B/s",
        "KB/s",
        "MB/s",
        "GB/s"
    ];
    let v = safe;
    let i = 0;
    while(v >= 1024 && i < units.length - 1){
        v /= 1024;
        i += 1;
    }
    const d = i === 0 || v >= 100 ? 0 : v >= 10 ? 0 : 1;
    return `${v.toFixed(d)} ${units[i]}`;
}
export function fmtTemp(c, unit) {
    if (c === undefined || !Number.isFinite(c)) return "—";
    return unit === "fahrenheit" ? `${Math.round(c * 1.8 + 32)}°F` : `${Math.round(c)}°`;
}
export function fmtUptime(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const d = Math.floor(s / 86400);
    const h = Math.floor(s % 86400 / 3600);
    const m = Math.floor(s % 3600 / 60);
    if (d > 0) return `${d} 天 ${h} 小时`;
    if (h > 0) return `${h} 小时 ${m} 分钟`;
    return `${m} 分钟`;
}
export function pressureColor(level) {
    if (level === "critical") return "var(--m-danger)";
    if (level === "warn") return "var(--m-warn)";
    return "var(--m-ok)";
}
export function renderRing(opts) {
    const r = (opts.size - opts.stroke) / 2;
    const c = 2 * Math.PI * r;
    const pct = Math.max(0, Math.min(1, opts.ratio));
    const offset = c * (1 - pct);
    const titleAttr = opts.title ? ` title="${esc(opts.title)}"` : "";
    return `
    <div class="ring-wrap" style="width:${opts.size}px;height:${opts.size}px"${titleAttr}>
      <svg width="${opts.size}" height="${opts.size}" viewBox="0 0 ${opts.size} ${opts.size}" aria-hidden="true">
        <circle cx="${opts.size / 2}" cy="${opts.size / 2}" r="${r}" fill="none" stroke="var(--m-track)" stroke-width="${opts.stroke}" />
        <circle cx="${opts.size / 2}" cy="${opts.size / 2}" r="${r}" fill="none" stroke="${opts.color}" stroke-width="${opts.stroke}" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" />
      </svg>
      <div class="ring-center">
        <span class="ring-val mono">${opts.valueHtml}</span>
        ${opts.labelHtml ? `<span class="ring-lbl">${opts.labelHtml}</span>` : ""}
      </div>
    </div>
  `;
}
export function renderMemoryRing(opts) {
    const r = (opts.size - opts.stroke) / 2;
    const c = 2 * Math.PI * r;
    const segs = [
        {
            ratio: Math.max(0, Math.min(1, opts.appRatio)),
            color: "var(--m-user)"
        },
        {
            ratio: Math.max(0, Math.min(1, opts.wiredRatio)),
            color: "var(--m-sys)"
        },
        {
            ratio: Math.max(0, Math.min(1, opts.compRatio)),
            color: "var(--m-warn)"
        }
    ];
    let acc = 0;
    const circles = segs.map((s)=>{
        const len = s.ratio * c;
        const dashOffset = -acc * c;
        acc += s.ratio;
        if (len <= 0.4) return "";
        return `<circle cx="${opts.size / 2}" cy="${opts.size / 2}" r="${r}" fill="none" stroke="${s.color}" stroke-width="${opts.stroke}" stroke-dasharray="${len.toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}" />`;
    }).join("");
    return `
    <div class="ring-wrap" style="width:${opts.size}px;height:${opts.size}px">
      <svg width="${opts.size}" height="${opts.size}" viewBox="0 0 ${opts.size} ${opts.size}" aria-hidden="true">
        <circle cx="${opts.size / 2}" cy="${opts.size / 2}" r="${r}" fill="none" stroke="var(--m-track)" stroke-width="${opts.stroke}" />
        ${circles}
      </svg>
      <div class="ring-center">
        <span class="ring-val mono" style="font-size:${Math.round(opts.size * 0.23)}px">${opts.usedPct}%</span>
        <span class="ring-lbl" style="font-size:${Math.max(9, Math.round(opts.size * 0.11))}px">内存</span>
      </div>
    </div>
  `;
}
export function renderCpuChart(history, slots = 48) {
    const slice = history.slice(-slots);
    const pad = Math.max(0, slots - slice.length);
    const cols = [];
    for(let i = 0; i < pad; i++){
        cols.push('<div class="stacked-col"></div>');
    }
    for (const h of slice){
        const userH = Math.max(0, Math.min(100, h.cpuUser));
        const sysH = Math.max(0, Math.min(100 - userH, h.cpuSys));
        const total = Math.max(1.5, userH + sysH);
        const sysRatio = sysH / 100;
        const userRatio = userH / 100;
        cols.push(`<div class="stacked-col" title="总 ${Math.round(total)}% · 用户 ${Math.round(userH)}% · 系统 ${Math.round(sysH)}%">` + `<span class="stacked-seg sys" style="height:${sysRatio * 100}%"></span>` + `<span class="stacked-seg user" style="height:${userRatio * 100}%"></span>` + `</div>`);
    }
    return `<div class="stacked-chart">${cols.join("")}</div>`;
}
export function renderBidirChart(upValues, downValues, kind, slots = 44) {
    const upSlice = upValues.slice(-slots);
    const downSlice = downValues.slice(-slots);
    const peakUp = Math.max(1024, ...upSlice);
    const peakDown = Math.max(1024, ...downSlice);
    const pad = Math.max(0, slots - upSlice.length);
    const upClass = kind === "disk" ? "up" : "net-rx";
    const downClass = kind === "disk" ? "down" : "net-tx";
    const cols = [];
    for(let i = 0; i < pad; i++){
        cols.push('<div class="bidir-col"><div class="bidir-half top"></div><div class="bidir-half bot"></div></div>');
    }
    for(let i = 0; i < upSlice.length; i++){
        const u = Math.min(1, Math.max(0.03, (upSlice[i] ?? 0) / peakUp));
        const d = Math.min(1, Math.max(0.03, (downSlice[i] ?? 0) / peakDown));
        cols.push(`<div class="bidir-col">` + `<div class="bidir-half top"><span class="bidir-bar ${upClass}" style="transform:scaleY(${u.toFixed(3)})"></span></div>` + `<div class="bidir-half bot"><span class="bidir-bar ${downClass}" style="transform:scaleY(${d.toFixed(3)})"></span></div>` + `</div>`);
    }
    return {
        html: `<div class="bidir-chart">${cols.join("")}</div>`,
        peakUp,
        peakDown
    };
}
export function renderTopList(tab, snap, settings, limit = settings.topLimit) {
    const raw = snap.top[tab] ?? [];
    const items = raw.slice(0, limit);
    if (items.length === 0) {
        return `<div class="empty-hint">等待下一次进程采样…</div>`;
    }
    const maxVal = Math.max(1, ...items.map((it)=>tab === "network" && it.value === 0 ? it.secondary ?? 1 : it.value));
    return items.map((it, idx)=>{
        const ratioBase = tab === "network" && it.value === 0 ? it.secondary ?? 0 : it.value;
        const ratio = Math.max(0.04, Math.min(1, ratioBase / maxVal));
        let primary = "";
        let sub = "";
        switch(tab){
            case "cpu":
                primary = `${it.value.toFixed(1)}%`;
                break;
            case "memory":
                primary = fmtBytes(it.value, 1);
                break;
            case "network":
                primary = it.value > 0 ? fmtRate(it.value, settings.netUnit) : fmtBytes(it.secondary ?? 0, 1);
                if (it.value > 0 && it.secondary) sub = `累计 ${fmtBytes(it.secondary, 1)}`;
                break;
            case "disk":
                primary = `${Math.round(it.value).toLocaleString()} 页`;
                break;
            case "power":
                primary = it.value.toFixed(1);
                break;
        }
        return `
        <div class="top-row">
          <div class="top-row-fill" style="transform:scaleX(${ratio.toFixed(3)})"></div>
          <span class="top-rank mono">${idx + 1}</span>
          <span class="top-name">
            <b title="${esc(it.name)}">${esc(it.name)}</b>
            ${it.pid > 0 ? `<span class="top-pid mono">#${it.pid}</span>` : ""}
          </span>
          <span class="top-val mono">${esc(primary)}${sub ? `<span class="top-sub">${esc(sub)}</span>` : ""}</span>
        </div>
      `;
    }).join("");
}
export function pointFromSnapshot(s) {
    const memUsed = s.memory.totalBytes > 0 ? Math.round(s.memory.usedBytes / s.memory.totalBytes * 1000) / 10 : 0;
    return {
        t: s.timestampMs,
        cpuUser: s.cpu.userPct,
        cpuSys: s.cpu.systemPct,
        memPress: s.memory.pressurePct,
        memUsed,
        gpu: s.gpu.usagePct ?? 0,
        diskR: s.disk.readBps,
        diskW: s.disk.writeBps,
        netRx: s.network.rxBps,
        netTx: s.network.txBps
    };
}
