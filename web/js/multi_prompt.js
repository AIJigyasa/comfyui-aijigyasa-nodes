import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { BRAND_YELLOW } from "./brand.js";

// Multi Prompt Queue: a list of prompts, one per run.
// Before each queued run the widget hook picks a prompt; it is marked "queued" only
// once the server accepts that run, and ticked only when the run succeeds.

const TYPE = "AijigyasaMultiPrompt";
const ALL_DONE = "__done__";
const DONE_GREEN = "#3fb950";
const ROW_H = 64;
const LIST_H = 5 * ROW_H;

const INPUT_CSS = "background:#0d0d0d;border:1px solid #333;border-radius:4px;color:#ddd;" +
    "font:11px monospace;padding:4px 6px;box-sizing:border-box;min-width:0;";
const BTN_CSS = "border:none;border-radius:4px;cursor:pointer;font:11px sans-serif;padding:4px 8px;" +
    "background:#333;color:#ddd;flex:none;";

// keyed "nodeId:itemId" and kept outside the node, so ticks survive switching workflow tabs
const queued = new Map();    // key -> prompt_id
const succeeded = new Set(); // keys that rendered; kept until reset so every reload gets its tick
const runs = new Map();      // prompt_id -> [key]
const finished = new Map();  // prompt_id -> success, for runs that ended before queuePrompt returned

const uid = () => Math.random().toString(36).slice(2, 10);

function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
}

function hideWidget(w) {
    w.type = "hidden";
    w.hidden = true;
    w.options = { ...(w.options || {}), hidden: true };
    w.computeSize = () => [0, -4];
    if (w.element) w.element.style.display = "none";
}

// ids in the API prompt look like "5", or "12:5" for a node inside subgraph 12
function findNode(id) {
    let graph = app.rootGraph ?? app.graph;
    const path = String(id).split(":");
    for (const part of path.slice(0, -1)) graph = graph?.getNodeById(Number(part))?.subgraph;
    return graph?.getNodeById(Number(path.at(-1)));
}

// Walk the open workflow rather than remembering instances: a copy left over from before
// a reload used to take the ticks, and the node on screen never showed them.
function syncAll(graph = app.rootGraph ?? app.graph) {
    for (const n of graph?._nodes ?? []) {
        n._mpSync?.();
        if (n.subgraph) syncAll(n.subgraph);
    }
}

function settle(promptId, ok) {
    const keys = runs.get(promptId);
    if (!keys) {
        finished.set(promptId, ok);
        if (finished.size > 50) finished.delete(finished.keys().next().value);
        return;
    }
    runs.delete(promptId);
    for (const k of keys) {
        queued.delete(k);
        if (ok) succeeded.add(k);  // a failed or stopped run stays pending
    }
    syncAll();
}

function hookApi() {
    const orig = api.queuePrompt;
    api.queuePrompt = async function (number, data, ...rest) {
        const res = await orig.call(this, number, data, ...rest);
        try {
            const list = [];
            for (const [id, n] of Object.entries(data?.output ?? {})) {
                if (n.class_type !== TYPE) continue;
                const node = findNode(id);
                const item = n.inputs.current;
                if (node && item && item !== ALL_DONE) {
                    const key = `${node.id}:${item}`;
                    queued.set(key, res.prompt_id);
                    list.push(key);
                }
            }
            if (list.length && res?.prompt_id) {
                runs.set(res.prompt_id, list);
                if (finished.has(res.prompt_id)) {
                    const ok = finished.get(res.prompt_id);
                    finished.delete(res.prompt_id);
                    settle(res.prompt_id, ok);
                }
                syncAll();
            }
        } catch (e) { console.warn("[aijigyasa] multi prompt tracking failed", e); }
        return res;
    };
    api.addEventListener("execution_success", (e) => settle(e.detail.prompt_id, true));
    api.addEventListener("execution_error", (e) => settle(e.detail.prompt_id, false));
    api.addEventListener("execution_interrupted", (e) => settle(e.detail.prompt_id, false));
}

app.registerExtension({
    name: "aijigyasa.MultiPrompt",
    setup() { hookApi(); },
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== TYPE) return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;
            const orderW = node.widgets.find((w) => w.name === "order");
            const entriesW = node.widgets.find((w) => w.name === "entries");
            const currentW = node.widgets.find((w) => w.name === "current");
            hideWidget(entriesW);
            hideWidget(currentW);

            let items = [];
            const key = (e) => `${node.id}:${e.id}`;
            const busy = (e) => queued.has(key(e));
            const myRuns = () => new Set(items.filter(busy).map((e) => queued.get(key(e))));

            const save = () => {
                entriesW.value = JSON.stringify(items);
                node.graph?.setDirtyCanvas(true, true);
            };
            const usable = () => items.filter((e) => e.text.trim());
            const pending = () => usable().filter((e) => !e.done && !busy(e));

            currentW.beforeQueued = () => {
                const left = pending();
                if (!left.length) {
                    // everything already on its way is not "done"; say which case this is in the panel
                    currentW.value = usable().length ? ALL_DONE : "";
                    return;
                }
                const i = orderW.value === "random" ? Math.floor(Math.random() * left.length) : 0;
                currentW.value = left[i].id;
            };

            // ---- panel ----
            const root = el("div", "display:flex;flex-direction:column;gap:5px;padding:6px;background:#151515;" +
                "border-radius:6px;box-sizing:border-box;overflow:hidden;");
            const bar = el("div", "display:flex;gap:4px;flex-wrap:wrap;align-items:center;");
            const runBtn = el("button", BTN_CSS + `background:${BRAND_YELLOW};color:#111;font-weight:600;`, "▶ queue all");
            const stopBtn = el("button", BTN_CSS, "■ stop");
            const resetBtn = el("button", BTN_CSS, "↺ reset ticks");
            const addBtn = el("button", BTN_CSS, "+ add");
            const pasteBtn = el("button", BTN_CSS, "paste list");
            const clearBtn = el("button", BTN_CSS, "clear");
            bar.append(runBtn, stopBtn, resetBtn, addBtn, pasteBtn, clearBtn);

            const status = el("div", "color:#999;font:11px sans-serif;");
            const progress = el("div", "height:4px;background:#2a2a2a;border-radius:2px;overflow:hidden;flex:none;");
            const fill = el("div", `height:100%;width:0;background:${DONE_GREEN};`);
            progress.appendChild(fill);

            const bulk = el("div", "display:none;flex-direction:column;gap:4px;");
            const bulkText = el("textarea", INPUT_CSS + "height:90px;resize:none;");
            bulkText.placeholder = "one prompt per line";
            const bulkAdd = el("button", BTN_CSS + "align-self:flex-start;", "add these");
            bulk.append(bulkText, bulkAdd);

            const list = el("div", `display:flex;flex-direction:column;gap:4px;overflow-y:auto;height:${LIST_H}px;flex:none;`);
            root.append(bar, status, progress, bulk, list);
            root.addEventListener("pointerdown", (e) => e.stopPropagation());
            root.addEventListener("keydown", (e) => e.stopPropagation());
            root.addEventListener("wheel", (e) => {
                const ta = e.target.closest?.("textarea");
                const scroller = ta && ta.scrollHeight > ta.clientHeight ? ta
                    : list.contains(e.target) && list.scrollHeight > list.clientHeight ? list : null;
                if (scroller) { e.stopPropagation(); return; }
                e.preventDefault();
                app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", e));
            }, { passive: false });

            const rows = new Map();  // item id -> {row, mark}
            const paint = () => {
                for (const e of items) {
                    const r = rows.get(e.id);
                    if (!r) continue;
                    const on = busy(e);
                    r.row.style.borderColor = e.done ? DONE_GREEN : on ? BRAND_YELLOW : "#2a2a2a";
                    r.mark.textContent = e.done ? "✔" : on ? "…" : "○";
                    r.mark.style.color = e.done ? DONE_GREEN : on ? BRAND_YELLOW : "#777";
                }
                const all = usable(), done = all.filter((e) => e.done).length;
                const empty = items.length - all.length;
                const waiting = items.filter(busy).length;
                status.textContent = `${done}/${all.length} done` + (waiting ? `, ${waiting} queued` : "") +
                    (empty ? `, ${empty} empty (skipped)` : "") +
                    (all.length && done === all.length ? " · all finished" : "");
                fill.style.width = all.length ? `${(100 * done) / all.length}%` : "0";
                node.graph?.setDirtyCanvas(true, false);
            };

            const render = () => {
                list.innerHTML = "";
                rows.clear();
                items.forEach((e, i) => {
                    const row = el("div", `display:flex;gap:4px;align-items:stretch;padding:3px;flex:none;height:${ROW_H - 4}px;` +
                        "box-sizing:border-box;background:#1d1d1d;border:2px solid #2a2a2a;border-radius:5px;");
                    const side = el("div", "display:flex;flex-direction:column;align-items:center;width:20px;flex:none;");
                    const mark = el("div", "cursor:pointer;font-size:14px;", "○");
                    mark.title = "Click to tick (skip) or untick (run again)";
                    side.append(el("div", "color:#666;font:10px sans-serif;", String(i + 1)), mark);
                    const text = el("textarea", INPUT_CSS + "flex:1;resize:none;line-height:14px;");
                    text.value = e.text;
                    text.placeholder = "prompt";
                    const del = el("div", "color:#ff7b72;cursor:pointer;flex:none;padding:0 3px;align-self:center;", "✕");
                    del.title = "Delete";
                    row.append(side, text, del);

                    mark.addEventListener("click", () => {
                        if (busy(e)) return;
                        e.done = !e.done;
                        if (!e.done) succeeded.delete(key(e));
                        save(); paint();
                    });
                    text.addEventListener("input", () => {
                        e.text = text.value;
                        e.done = false;  // a changed prompt has not been rendered yet
                        succeeded.delete(key(e));
                        save(); paint();
                    });
                    del.addEventListener("click", () => {
                        items = items.filter((x) => x !== e);
                        queued.delete(key(e));
                        save(); render();
                    });
                    list.appendChild(row);
                    rows.set(e.id, { row, mark });
                });
                paint();
            };

            const add = (texts) => {
                // drop untouched blank rows so a pasted list does not start after an empty one
                items = items.filter((e) => e.text.trim());
                for (const t of texts) items.push({ id: uid(), text: t, done: false });
                save(); render();
                list.scrollTop = list.scrollHeight;
            };

            addBtn.addEventListener("click", () => {
                items.push({ id: uid(), text: "", done: false });
                save(); render();
                list.scrollTop = list.scrollHeight;
                rows.get(items.at(-1).id)?.row.querySelector("textarea").focus();
            });
            pasteBtn.addEventListener("click", () => {
                const open = bulk.style.display === "none";
                bulk.style.display = open ? "flex" : "none";
                resize();
                if (open) bulkText.focus();
            });
            bulkAdd.addEventListener("click", () => {
                const texts = bulkText.value.split(/\r?\n/).map((t) => t.trim()).filter(Boolean);
                if (texts.length) add(texts);
                bulkText.value = "";
                bulk.style.display = "none";
                resize();
            });
            runBtn.addEventListener("click", async () => {
                const n = pending().length;
                if (!n) {
                    status.textContent = !usable().length ? "add a prompt first"
                        : items.some(busy) ? "already queued" : "all finished · press reset ticks to run again";
                    return;
                }
                await app.queuePrompt(0, n);
            });
            stopBtn.addEventListener("click", async () => {
                const ids = myRuns();
                if (!ids.size) return;
                try {
                    for (const id of ids) await api.deleteItem("queue", id);
                    const q = await api.getQueue();
                    const running = q.Running ?? q.queue_running ?? [];
                    // interrupt only if the running job is one of ours
                    if (running.some((r) => ids.has(r.prompt_id ?? r.prompt?.[1] ?? r[1]))) await api.interrupt();
                } catch (e) { console.warn("[aijigyasa] stop failed", e); }
                for (const id of ids) runs.delete(id);
                for (const [k, id] of queued) if (ids.has(id)) queued.delete(k);
                paint();
            });
            resetBtn.addEventListener("click", () => {
                items.forEach((e) => { e.done = false; succeeded.delete(key(e)); });
                save(); paint();
            });
            clearBtn.addEventListener("click", () => {
                if (usable().length && !confirm(`Delete all ${items.length} prompts?`)) return;
                items = [{ id: uid(), text: "", done: false }];
                save(); render();
            });

            node._mpSync = () => {
                let ticked = false;
                for (const e of items) if (!e.done && succeeded.has(key(e))) { e.done = true; ticked = true; }
                if (ticked) save();
                paint();
            };

            const dw = node.addDOMWidget("multi_prompt", "prompts", root, { serialize: false, hideOnZoom: false });
            const panelH = () => LIST_H + 96 + (bulk.style.display === "none" ? 0 : 128);
            dw.computeSize = (w) => [w, panelH()];
            const resize = () => {
                const h = node.computeSize()[1];
                if (Number.isFinite(h)) node.setSize([Math.max(node.size[0], 380), h]);
                node.graph?.setDirtyCanvas(true, true);
            };

            node._mpLoad = () => {
                let data = [];
                try { data = JSON.parse(entriesW.value || "[]"); } catch { /* start empty */ }
                items = (Array.isArray(data) ? data : []).map((e) =>
                    ({ id: String(e.id ?? uid()), text: String(e.text ?? ""), done: !!e.done }));
                if (!items.length) items = [{ id: uid(), text: "", done: false }];
                save(); render();
                node._mpSync();
            };
            node._mpLoad();
            node.setSize([400, node.computeSize()[1]]);
        };

        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const r = onConfigure?.apply(this, arguments);
            for (const w of this.widgets ?? []) if (w.name === "entries" || w.name === "current") hideWidget(w);
            this._mpLoad?.();
            return r;
        };
    },
});
