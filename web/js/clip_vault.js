import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

function forwardWheelToCanvas(el, allowScroll) {
    el.addEventListener("wheel", (e) => {
        // Shift+wheel scrolls the clip list; plain wheel zooms the graph
        if (allowScroll && e.shiftKey) {
            e.preventDefault();
            e.stopPropagation();
            allowScroll.scrollTop += e.deltaY;
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", {
            clientX: e.clientX, clientY: e.clientY,
            deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode,
            ctrlKey: e.ctrlKey, metaKey: e.metaKey,
            shiftKey: false, altKey: e.altKey,
            bubbles: true, cancelable: true,
        }));
    }, { passive: false });
}

function clipUrl(c) {
    const params = new URLSearchParams({
        filename: c.filename,
        subfolder: c.subfolder || "",
        type: c.type || "output",
        rand: Math.random(),
    });
    return api.apiURL(`/view?${params.toString()}`);
}

function esc(t) {
    return String(t ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
}

function fmtSecs(s) {
    if (!Number.isFinite(s)) return null;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    return m < 60 ? `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`
        : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
}

// one short line for the row; every sampler and model in full for the tooltip
function describe(info) {
    const ss = info?.samplers ?? [];
    const short = [];
    if (ss.length) {
        const a = ss[0];
        short.push([a.steps != null && `${a.steps} steps`, a.sampler_name, a.scheduler,
            a.cfg != null && `cfg ${a.cfg}`].filter(Boolean).join(" · "));
        if (ss.length > 1) short.push(`+${ss.length - 1} sampler${ss.length > 2 ? "s" : ""}`);
    }
    const gen = fmtSecs(info?.gen_seconds);
    short.push(gen ? `⏱ ${gen}` : info && "gen_seconds" in info ? "⏱ time unknown" : "");
    const full = ss.map((a) => `${a.node}: ` + Object.entries(a).filter(([k]) => k !== "node")
        .map(([k, v]) => `${k}=${v}`).join(", "));
    if (info?.models?.length) full.push("models: " + info.models.join(", "));
    if (gen) full.push(`generation time: ${gen} (queue start to vault)`);
    if (!info || !Object.keys(info).length) full.push("stored before settings were recorded");
    return { short: short.filter(Boolean).join(" · "), full: full.join("\n") };
}

const clipName = (c, i) => c?.name || `clip ${i + 1}`;

const FIXED_OUTPUTS = 3;   // images, audio, fps
const MAX_CLIP_OUTPUTS = 16;

// One clip_N output per stored clip. Links bind to output INDEX, so outputs are
// only ever added or removed at the end, and a connected one is never removed.
function syncClipOutputs(node, clips) {
    const want = FIXED_OUTPUTS + Math.min(clips.length, MAX_CLIP_OUTPUTS);
    node.outputs ??= [];
    while (node.outputs.length < want) {
        node.addOutput(`clip_${node.outputs.length - FIXED_OUTPUTS + 1}`, "IMAGE");
    }
    let removed = 0;
    while (node.outputs.length > want) {
        const last = node.outputs[node.outputs.length - 1];
        if (last.links?.length) break;
        node.removeOutput(node.outputs.length - 1);
        removed++;
    }
    node.outputs.forEach((o, i) => {
        if (i < FIXED_OUTPUTS) return;
        const k = i - FIXED_OUTPUTS;
        const c = clips[k];
        const secs = c?.fps ? (c.frames / c.fps).toFixed(1) : null;
        o.label = c ? `${clipName(c, k)} · ${secs}s` : `clip ${k + 1} (deleted)`;
    });
    const sz = node.computeSize();
    // a new node starts with all 16 clip sockets; without giving their rows back it stays very tall
    const kept = node.size[1] - removed * (window.LiteGraph?.NODE_SLOT_HEIGHT || 20);
    if (Number.isFinite(sz[1])) node.setSize([node.size[0], Math.max(kept, sz[1])]);
    node.graph?.setDirtyCanvas(true, true);
}

app.registerExtension({
    name: "aijigyasa.ClipVault",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AijigyasaClipVault") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;

            const container = document.createElement("div");
            container.style.cssText =
                "display:flex;flex-direction:column;width:100%;height:100%;" +
                "background:#111;border-radius:4px;overflow:hidden;user-select:none;";

            const header = document.createElement("div");
            header.style.cssText =
                "display:flex;align-items:center;justify-content:space-between;" +
                "padding:4px 8px;background:#1c1c1c;flex:none;";
            const title = document.createElement("div");
            title.textContent = "vault: empty";
            title.style.cssText = "font:11px monospace;color:#aaa;";
            const clearBtn = document.createElement("div");
            clearBtn.textContent = "clear all";
            clearBtn.style.cssText =
                "font:11px monospace;color:#ff7b72;cursor:pointer;padding:1px 6px;" +
                "border:1px solid #553;border-radius:3px;";
            header.append(title, clearBtn);

            const list = document.createElement("div");
            list.style.cssText =
                "flex:1 1 auto;min-height:0;max-height:320px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;padding:4px;";

            container.append(header, list);
            forwardWheelToCanvas(container, list);
            for (const el of [container, list, clearBtn]) {
                el.addEventListener("pointerdown", (e) => e.stopPropagation());
            }

            const vaultName = () =>
                node.widgets?.find((w) => w.name === "vault_name")?.value || "default";
            const selWidget = () =>
                node.widgets?.find((w) => w.name === "select_clip");

            let selected = -1;

            const render = (clips) => {
                list.innerHTML = "";
                title.textContent = `vault: ${vaultName()} (${clips.length} clip${clips.length === 1 ? "" : "s"})`;
                clips.forEach((c, i) => {
                    const row = document.createElement("div");
                    const isSel = i === selected;
                    row.style.cssText =
                        "display:flex;align-items:center;gap:6px;padding:3px;border-radius:4px;" +
                        `background:${isSel ? "rgba(88,166,255,.18)" : "#191919"};` +
                        `border:1px solid ${isSel ? "#58a6ff" : "#2a2a2a"};cursor:pointer;flex:none;`;

                    const vid = document.createElement("video");
                    vid.muted = true;
                    vid.loop = true;
                    vid.playsInline = true;
                    vid.src = clipUrl(c);
                    vid.style.cssText =
                        "width:96px;height:54px;object-fit:cover;border-radius:3px;background:#000;flex:none;";
                    row.addEventListener("mouseenter", () => vid.play().catch(() => {}));
                    row.addEventListener("mouseleave", () => vid.pause());

                    const meta = document.createElement("div");
                    meta.style.cssText = "flex:1;min-width:0;font:11px monospace;color:#ccc;";
                    const secs = c.fps ? (c.frames / c.fps).toFixed(1) : "?";
                    const d = describe(c.info);
                    meta.title = d.full;
                    meta.innerHTML =
                        `<div style="color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">` +
                        `${esc(clipName(c, i))}${isSel ? " · selected" : ""}</div>` +
                        `<div style="color:#888;">${c.frames}f · ${secs}s · ${esc(c.time || "")}</div>` +
                        (d.short ? `<div style="color:#F5C518;white-space:nowrap;overflow:hidden;` +
                            `text-overflow:ellipsis;">${esc(d.short)}</div>` : "");

                    const ren = document.createElement("div");
                    ren.textContent = "✎";
                    ren.title = "Rename this clip";
                    ren.style.cssText = "color:#ccc;font-size:13px;padding:2px 4px;cursor:pointer;flex:none;";
                    ren.addEventListener("click", async (e) => {
                        e.stopPropagation();
                        const v = prompt(`New name for ${clipName(c, i)} (empty = back to "clip ${i + 1}"):`,
                            c.name || "");
                        if (v === null) return;
                        await api.fetchApi("/aijigyasa/vault/rename", {
                            method: "POST",
                            body: JSON.stringify({ vault: vaultName(), index: i, name: v }),
                        });
                        refresh();
                    });

                    const del = document.createElement("div");
                    del.textContent = "✕";
                    del.title = "Delete this clip";
                    del.style.cssText =
                        "color:#ff7b72;font-size:13px;padding:2px 6px;cursor:pointer;flex:none;";
                    del.addEventListener("click", async (e) => {
                        e.stopPropagation();
                        if (!confirm(`Delete clip ${i + 1} from vault "${vaultName()}"?`)) return;
                        const res = await api.fetchApi("/aijigyasa/vault/delete", {
                            method: "POST",
                            body: JSON.stringify({ vault: vaultName(), index: i }),
                        });
                        const m = await res.json();
                        if (selected >= m.clips.length) selected = m.clips.length - 1;
                        refresh();
                    });

                    row.addEventListener("click", () => {
                        selected = i;
                        const w = selWidget();
                        if (w) w.value = i + 1;
                        node.graph?.setDirtyCanvas(true, false);
                        render(clips);
                    });

                    row.append(vid, meta, ren, del);
                    list.appendChild(row);
                });
            };

            const refresh = async () => {
                try {
                    const res = await api.fetchApi(
                        `/aijigyasa/vault/list?vault=${encodeURIComponent(vaultName())}`);
                    const m = await res.json();
                    const name = vaultName();
                    const clips = (m.clips || []).map((c) => ({
                        filename: c.file,
                        subfolder: `aijigyasa_vault/${name}`,
                        type: "output",
                        time: c.time,
                        frames: c.frames,
                        fps: c.fps,
                        name: c.name || "",
                        info: c.info,
                    }));
                    if (selected < 0) selected = clips.length - 1;
                    render(clips);
                    syncClipOutputs(node, clips);
                } catch (e) {
                    console.warn("[aijigyasa] vault list failed", e);
                }
            };

            clearBtn.addEventListener("click", async (e) => {
                e.stopPropagation();
                if (!confirm(`Delete ALL clips in vault "${vaultName()}"?`)) return;
                await api.fetchApi("/aijigyasa/vault/clear", {
                    method: "POST",
                    body: JSON.stringify({ vault: vaultName() }),
                });
                selected = -1;
                refresh();
            });

            // refresh when the vault name changes
            let lastVault = null;
            setInterval(() => {
                const v = vaultName();
                if (v !== lastVault) {
                    lastVault = v;
                    selected = -1;
                    refresh();
                }
            }, 800);

            const widget = node.addDOMWidget("clip_vault", "preview", container, {
                serialize: false,
                hideOnZoom: false,
            });
            widget.computeSize = (width) => {
                const w = Number(width) || node.size?.[0] || 340;
                return [w, 240];
            };
            const initH = node.computeSize()[1];
            node.setSize([340, Number.isFinite(initH) ? initH : 340]);

            node._cvRefresh = (data) => {
                if (Number.isInteger(data?.selected)) selected = data.selected;
                refresh();
            };
            refresh();
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            onExecuted?.apply(this, arguments);
            const data = message?.clip_vault?.[0];
            if (data && this._cvRefresh) this._cvRefresh(data);
        };
    },
});
