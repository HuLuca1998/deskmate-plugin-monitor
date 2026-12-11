import { readSystemSnapshot } from "../system/snapshot.js";
import { createHistoryAssembler } from "./history.js";
export function watchPage(ctx, receive, visibility, receiveHistory) {
    let visible;
    let generation = 0;
    let stopped = false;
    let unsubscribe;
    let historyTimer;
    let historyEpoch = 0;
    const assemble = createHistoryAssembler();
    const readCachedHistory = async (epoch)=>{
        const raw = await ctx.cache.read("history").catch(()=>null);
        if (!stopped && epoch === historyEpoch && Array.isArray(raw)) {
            receiveHistory(raw.filter((p)=>typeof p === "object" && p !== null));
        }
    };
    const offHistory = receiveHistory ? ctx.onMessage("history", (raw)=>{
        if (stopped) return;
        const history = assemble(raw);
        if (history === undefined) return;
        clearTimeout(historyTimer);
        ++historyEpoch;
        receiveHistory(history);
    }) : undefined;
    const requestHistory = ()=>{
        if (!receiveHistory) return;
        clearTimeout(historyTimer);
        const epoch = ++historyEpoch;
        historyTimer = setTimeout(()=>{
            void readCachedHistory(epoch);
        }, 3000);
        void ctx.broadcast("history.request", null).catch(()=>{});
    };
    requestHistory();
    const startSnapshots = ()=>{
        const current = generation;
        let pushed = false;
        const accept = (raw)=>{
            if (stopped || !visible || current !== generation) return false;
            const snapshot = readSystemSnapshot(raw);
            if (!snapshot) return false;
            receive(snapshot);
            return true;
        };
        unsubscribe = ctx.onMessage("system.snapshot", (raw)=>{
            if (accept(raw)) pushed = true;
        });
        void ctx.call("system.snapshot").then((raw)=>{
            if (!pushed) accept(raw);
        }).catch(()=>{});
    };
    const setVisible = (next)=>{
        if (stopped || visible === next) return;
        const resuming = visible === false;
        visible = next;
        ++generation;
        unsubscribe?.();
        unsubscribe = undefined;
        visibility(next);
        if (!next) return;
        if (resuming) requestHistory();
        startSnapshots();
    };
    const offVisibility = ctx.ui.onVisibility(setVisible);
    setVisible(ctx.ui.visible());
    return ()=>{
        stopped = true;
        clearTimeout(historyTimer);
        ++historyEpoch;
        ++generation;
        unsubscribe?.();
        offHistory?.();
        offVisibility();
    };
}
