import { readSystemSnapshot } from "../system/snapshot.js";
import { readHistory } from "./history.js";
export const PAGE_PERIOD_MS = 1500;
export function watchPage(ctx, receive, visibility, receiveHistory) {
    let visible;
    let generation = 0;
    let stopped = false;
    let lastTs = 0;
    let timer;
    const live = (gen)=>!stopped && visible === true && gen === generation;
    const schedule = ()=>{
        clearTimeout(timer);
        timer = undefined;
        if (!live(generation)) return;
        const gen = generation;
        timer = setTimeout(()=>poll(gen), PAGE_PERIOD_MS);
    };
    const accept = (raw, gen)=>{
        if (!live(gen)) return;
        const snapshot = readSystemSnapshot(raw);
        if (!snapshot || snapshot.timestampMs <= lastTs) return;
        lastTs = snapshot.timestampMs;
        receive(snapshot);
        schedule();
    };
    function poll(gen) {
        if (!live(gen)) return;
        schedule();
        void ctx.call("sample").then((raw)=>accept(raw, gen)).catch(()=>{});
    }
    const loadHistory = (gen)=>{
        if (!receiveHistory) return;
        void ctx.call("history").then((raw)=>{
            if (!live(gen)) return;
            const history = readHistory(raw);
            if (history) receiveHistory(history);
        }).catch(()=>{});
    };
    const offSnapshot = ctx.onMessage("system.snapshot", (raw)=>accept(raw, generation));
    const setVisible = (next)=>{
        if (stopped || visible === next) return;
        visible = next;
        const gen = ++generation;
        clearTimeout(timer);
        timer = undefined;
        visibility(next);
        if (!next) return;
        loadHistory(gen);
        poll(gen);
    };
    const offVisibility = ctx.ui.onVisibility(setVisible);
    setVisible(ctx.ui.visible());
    return ()=>{
        stopped = true;
        ++generation;
        clearTimeout(timer);
        offSnapshot();
        offVisibility();
    };
}
