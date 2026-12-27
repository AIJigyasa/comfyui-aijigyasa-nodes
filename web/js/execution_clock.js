import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { ROOT_CATEGORY, BRAND_YELLOW, brandNodeType } from "./brand.js";

// Execution Clock: times each queued run from start to finish, lists the
// slowest nodes, and plays a tone when it ends. Frontend-only (isVirtualNode);
// it listens to the server's progress events and is never sent to the server.

const TYPE = "AijigyasaExecutionClock";
const MAX_LINES = 14; // past this the list scrolls instead of the node growing
const TONES = ["chime", "bell", "beep", "rise", "none"];

// ---------- one shared timer, however many clock nodes are on the canvas ----------
const run = {
    state: "idle",        // idle | running | done | error | stopped
    promptId: null, start: 0, end: 0,
    current: null, currentStart: 0,
    nodeTimes: new Map(), // node id -> ms
    cached: 0, last: null, // last = { ms, state }
};

function clocks() {
    const g = app.graph;
    return (g?._nodes ?? g?.nodes ?? []).filter((n) => n.type === TYPE);
}

function closeCurrent(now) {
    if (run.current != null) {
        const id = String(run.current);
        run.nodeTimes.set(id, (run.nodeTimes.get(id) ?? 0) + (now - run.currentStart));
        for (const c of clocks()) if (c.watchedId() === id) c.watchedDone(now - run.start);
    }
    run.current = null;
}

function finish(state, promptId) {
    // a run ends once: execution_success and the legacy "executing null" both fire
    if (run.state !== "running" || (promptId && run.promptId && promptId !== run.promptId)) return;
    const now = performance.now();
    closeCurrent(now);
    run.state = state;
    run.end = now;
    run.last = { ms: now - run.start, state };
    // clocks watching a node already chimed for it; one of the others marks the end.
    // A failure always sounds, since the watched node may never get to run.
    const all = clocks();
    const unwatched = all.filter((c) => c.watchedId() == null);
    const ringer = state === "error" ? all[0] : unwatched[0];
    if (ringer) ringer.playEnd(state);
    for (const c of all) c.endRun();
}

api.addEventListener("execution_start", ({ detail }) => {
    Object.assign(run, {
        state: "running", promptId: detail?.prompt_id ?? null, start: performance.now(), end: 0,
        current: null, nodeTimes: new Map(), cached: 0,
    });
    for (const c of clocks()) c.watch = { status: "waiting", ms: NaN };
});
api.addEventListener("execution_cached", ({ detail }) => {
    const ids = (detail?.nodes ?? []).map(String);
    run.cached += ids.length;
    for (const c of clocks()) if (ids.includes(c.watchedId())) c.watch = { status: "cached", ms: 0 };
});
api.addEventListener("executing", ({ detail }) => {
    if (run.state !== "running") return;
    const node = detail && typeof detail === "object" ? detail.node : detail;
    const now = performance.now();
    closeCurrent(now);
    if (node == null) return finish("done", detail?.prompt_id);
    run.current = node;
    run.currentStart = now;
});
api.addEventListener("execution_success", ({ detail }) => finish("done", detail?.prompt_id));
api.addEventListener("execution_error", ({ detail }) => finish("error", detail?.prompt_id));
api.addEventListener("execution_interrupted", ({ detail }) => finish("stopped", detail?.prompt_id));

// ---------- sound ----------
let ctx = null;
function audio() {
    ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
}
// browsers only allow sound after a user gesture; the Queue click is one
window.addEventListener("pointerdown", () => { try { audio(); } catch {} }, { capture: true });

function note(ac, out, freq, t, dur, type = "sine") {
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
}

function playTone(tone, volume, failed) {
    if (tone === "none") return;
    const ac = audio();
    const out = ac.createGain();
    out.gain.value = Math.max(0, Math.min(1, volume / 100)) * 0.4;
    out.connect(ac.destination);
    const t = ac.currentTime + 0.02;
    if (failed) {
        // a low falling pair, so a failure never sounds like success from another room
        note(ac, out, 330, t, 0.25, "square");
        note(ac, out, 220, t + 0.25, 0.45, "square");
        return;
    }
    if (tone === "chime") [784, 988, 1175].forEach((f, i) => note(ac, out, f, t + i * 0.12, 0.6));
    else if (tone === "bell") { note(ac, out, 880, t, 1.6); note(ac, out, 1760, t, 0.8); note(ac, out, 2637, t, 0.4); }
    else if (tone === "beep") { note(ac, out, 1000, t, 0.12, "square"); note(ac, out, 1000, t + 0.2, 0.12, "square"); }
    else if (tone === "rise") [523, 659, 784, 1047].forEach((f, i) => note(ac, out, f, t + i * 0.09, 0.35, "triangle"));
}

// ---------- node ----------
function fmt(ms) {
    if (!Number.isFinite(ms) || ms < 0) return "--";
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}:${(s % 60).toFixed(1).padStart(4, "0")}`;
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

function nodeName(id) {
    // subgraph nodes arrive as "outer:inner"; look the innermost one up when we can
    const n = app.graph?.getNodeById?.(id) ?? app.graph?.getNodeById?.(Number(id));
    return n ? `${n.title || n.type} #${id}` : `node #${id}`;
}

const STATE_TXT = { idle: "waiting for a run", running: "running", done: "finished",
    error: "FAILED", stopped: "stopped" };
const STATE_COL = { idle: "#888", running: BRAND_YELLOW, done: "#6fd36f", error: "#ff6b6b", stopped: "#ffb454" };

class ExecutionClockNode extends LiteGraph.LGraphNode {
    constructor(title) {
        super(title && title !== TYPE ? title : "Execution Clock");
        this.isVirtualNode = true;
        this.serialize_widgets = true;
        // virtual, so this link is never sent to the server; it only names the node to listen for
        this.addInput("when done", "*");
        this.watch = { status: "idle", ms: NaN };
        this.addWidget("toggle", "sound", true, () => {});
        this.addWidget("combo", "tone", "chime", () => {}, { values: TONES });
        this.addWidget("slider", "volume", 60, () => {}, { min: 0, max: 100, step: 1, precision: 0 });
        this.addWidget("toggle", "sound on error", true, () => {});
        this.addWidget("combo", "slowest nodes", "3", () => this.render(true), { values: ["0", "3", "5", "10"] });
        this.addWidget("button", "▶ test tone", null, () => playTone(this.w("tone"), this.w("volume"), false));

        const el = document.createElement("div");
        el.style.cssText = "display:flex;flex-direction:column;gap:2px;padding:6px 8px;background:#151515;" +
            "border-radius:6px;font:11px monospace;color:#bbb;overflow:hidden;height:100%;box-sizing:border-box;";
        this.$time = document.createElement("div");
        this.$time.style.cssText = "font:600 26px monospace;color:#fff;letter-spacing:1px;";
        this.$state = document.createElement("div");
        this.$watch = document.createElement("div");
        this.$watch.style.cssText = "display:none;";
        this.$detail = document.createElement("div");
        // the list scrolls inside the node once it outgrows it, instead of being cut off
        this.$detail.style.cssText = "white-space:pre;line-height:15px;color:#999;flex:1;min-height:0;" +
            "overflow:auto;scrollbar-width:thin;";
        el.append(this.$time, this.$state, this.$watch, this.$detail);
        el.addEventListener("wheel", (e) => {
            const d = this.$detail;
            const canScroll = d.contains(e.target) && !e.ctrlKey && (e.deltaY < 0
                ? d.scrollTop > 0 : d.scrollTop + d.clientHeight < d.scrollHeight - 1);
            if (canScroll) { e.stopPropagation(); return; } // let the list scroll
            e.preventDefault();
            app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", e));
        }, { passive: false });
        this.$detail.addEventListener("pointerdown", (e) => e.stopPropagation());
        const dw = this.addDOMWidget("clock", "clock", el, { serialize: false, hideOnZoom: false });
        dw.computeSize = (width) => [width, 80 + (this.$watch.style.display === "none" ? 0 : 15) +
            Math.min(this.detailLines(), MAX_LINES) * 15];

        this.size = [280, this.computeSize()[1]];
        this._tick = setInterval(() => this.render(false), 100);
        this.render(true);
    }

    w(name) { return this.widgets?.find((x) => x.name === name)?.value; }

    watchedId() {
        const link = this.inputs?.[0]?.link;
        if (link == null) return null;
        const l = this.graph?.links?.get?.(link) ?? this.graph?.links?.[link];
        return l ? String(l.origin_id) : null;
    }

    watchedDone(ms) {
        this.watch = { status: "done", ms };
        this.playEnd("done");
        this.render(true);
    }

    endRun() {
        const id = this.watchedId();
        // the connected node only runs if something downstream needs it; say so instead of staying silent
        if (id != null && this.watch.status === "waiting" && run.state === "done") this.watch.status = "skipped";
        // it never ran, so ring at the end of the run rather than leave you waiting for nothing
        if (id != null && run.state === "done" && (this.watch.status === "skipped" || this.watch.status === "cached")) {
            this.playEnd("done");
        }
        this.render(true);
    }

    onConnectionsChange() { this.render(true); }

    detailLines() {
        return 1 + (run.last || run.state === "running" ? Math.min(run.nodeTimes.size, Number(this.w("slowest nodes")) || 0) + 1 : 0);
    }

    playEnd(state) {
        if (!this.w("sound")) return;
        const failed = state === "error";
        if (failed && !this.w("sound on error")) return;
        if (state === "stopped") return; // you pressed stop; you know it ended
        try { playTone(this.w("tone"), this.w("volume"), failed); } catch (e) {
            console.warn("[aijigyasa] clock tone failed", e);
        }
    }

    render(full) {
        const running = run.state === "running";
        const now = performance.now();
        const ms = running ? now - run.start : run.last?.ms;
        this.$time.textContent = fmt(ms ?? NaN);
        this.$time.style.color = running ? BRAND_YELLOW : "#fff";
        if (!full && !running) return;

        let st = STATE_TXT[run.state];
        if (running && run.current != null) st += ` · ${nodeName(run.current)}`;
        this.$state.textContent = st;
        this.$state.style.color = STATE_COL[run.state];

        const id = this.watchedId();
        if (id == null) this.$watch.style.display = "none";
        else {
            const w = this.watch;
            const txt = {
                idle: "tone plays when it finishes",
                waiting: running ? "not finished yet" : "tone plays when it finishes",
                done: `finished at ${fmt(w.ms)} · tone played`,
                cached: "reused from cache, did not run · tone at end of run instead",
                skipped: "did not run (nothing after it needed it) · tone at end of run instead",
            }[w.status];
            this.$watch.textContent = `⏰ ${nodeName(id)}: ${txt}`;
            this.$watch.style.cssText = "display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" +
                `color:${w.status === "done" ? "#6fd36f" : w.status === "cached" || w.status === "skipped" ? "#ffb454" : "#bbb"};`;
        }

        const lines = [];
        if (run.cached) lines.push(`${run.cached} node(s) reused from cache`);
        else lines.push(running ? "" : run.last ? "nothing cached, everything ran" : "queue a prompt to time it");
        const k = Number(this.w("slowest nodes")) || 0;
        if (k && run.nodeTimes.size) {
            const times = new Map(run.nodeTimes);
            if (running && run.current != null) {
                const id = String(run.current);
                times.set(id, (times.get(id) ?? 0) + (now - run.currentStart));
            }
            lines.push("slowest:");
            [...times.entries()].sort((a, b) => b[1] - a[1]).slice(0, k)
                .forEach(([id, t]) => lines.push(`  ${fmt(t).padStart(7)}  ${nodeName(id)}`));
        }
        const txt = lines.join("\n");
        if (txt !== this.$detail.textContent || full) {
            this.$detail.textContent = txt;
            // grow to fit (up to MAX_LINES), never shrink below a size you dragged it to
            const h = this.computeSize()[1];
            if (Number.isFinite(h) && h > this.size[1] + 2) this.setSize([this.size[0], h]);
            this.graph?.setDirtyCanvas(true, true);
        }
    }

    onConfigure() {
        if (this.title === TYPE) this.title = "Execution Clock";
        this.render(true);
    }

    onRemoved() { clearInterval(this._tick); }

    computeSize() {
        const s = super.computeSize();
        return [Math.max(s[0], 260), s[1]];
    }
}

app.registerExtension({
    name: "aijigyasa.ExecutionClock",
    registerCustomNodes() {
        ExecutionClockNode.title = "Execution Clock";
        brandNodeType(ExecutionClockNode);
        LiteGraph.registerNodeType(TYPE, ExecutionClockNode);
        // registerNodeType derives category from the type name, so set it after
        ExecutionClockNode.category = `${ROOT_CATEGORY}/🔀 Logic & Flow`;
    },
});
