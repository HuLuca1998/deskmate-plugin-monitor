import { createHistoryAssembler } from "./history.js";
export function watchPage(ctx, receive, visibility, receiveHistory, doc = document) {
    let visible;
    let generation = 0;
    let stopped = false;
    let unsubscribe;
    const shared = !!(ctx.broadcast && ctx.onMessage && receiveHistory);
    let historyTimer;
    let historyEpoch = 0;
    const assemble = createHistoryAssembler();
    const readCachedHistory = async (epoch)=>{
        const raw = await ctx.cache.read("history").catch(()=>null);
        if (!stopped && epoch === historyEpoch && Array.isArray(raw)) {
            receiveHistory(raw.filter((p)=>typeof p === "object" && p !== null));
        }
    };
    const offHistory = shared ? ctx.onMessage("history", (raw)=>{
        if (stopped) return;
        const history = assemble(raw);
        if (history === undefined) return;
        clearTimeout(historyTimer);
        ++historyEpoch;
        receiveHistory(history);
    }) : undefined;
    const requestHistory = ()=>{
        if (!shared) return;
        clearTimeout(historyTimer);
        const epoch = ++historyEpoch;
        historyTimer = setTimeout(()=>{
            void readCachedHistory(epoch);
        }, 3000);
        void ctx.broadcast("history.request", null).catch(()=>{});
    };
    requestHistory();
    let cacheReady = !receiveHistory || shared;
    const startSnapshots = ()=>{
        const current = generation;
        const accept = (snapshot)=>{
            if (!stopped && visible && current === generation) receive(snapshot);
        };
        unsubscribe = ctx.system.onSnapshot(accept);
        void ctx.system.snapshot().then(accept).catch(()=>{});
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
        if (cacheReady) startSnapshots();
    };
    const fromDocument = ()=>setVisible(doc.visibilityState !== "hidden");
    const offVisibility = ctx.ui?.onVisibility ? ctx.ui.onVisibility(setVisible) : (doc.addEventListener("visibilitychange", fromDocument), ()=>doc.removeEventListener("visibilitychange", fromDocument));
    setVisible(ctx.ui?.onVisibility && ctx.ui.visible ? ctx.ui.visible() : doc.visibilityState !== "hidden");
    if (receiveHistory && !shared) {
        void readCachedHistory(historyEpoch).then(()=>{
            if (stopped) return;
            cacheReady = true;
            if (visible) startSnapshots();
        });
    }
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
