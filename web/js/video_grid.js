import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { BRAND_YELLOW } from "./brand.js";

function viewUrl(v) {
    const params = new URLSearchParams({
        filename: v.filename, subfolder: v.subfolder || "",
        type: v.type || "temp", rand: Math.random(),
    });
    return api.apiURL(`/view?${params.toString()}`);
}

function forwardWheelToCanvas(el) {
    el.addEventListener("wheel", (e) => {
        e.preventDefault();
        e.stopPropagation();
        app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", {
            clientX: e.clientX, clientY: e.clientY, deltaX: e.deltaX, deltaY: e.deltaY,
            deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
            shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true,
        }));
    }, { passive: false });
}

const CONTROLS_H = 30;

app.registerExtension({
    name: "aijigyasa.VideoGrid",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AijigyasaVideoGrid") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;
            const st = { clips: [], videos: [], focus: -1, audible: -1, cols: 1, rows: 1, aspect: 9 / 16 };

            const container = document.createElement("div");
            container.style.cssText =
                "position:relative;width:100%;height:100%;display:flex;flex-direction:column;" +
                "background:#111;border-radius:4px;overflow:hidden;user-select:none;";

            const grid = document.createElement("div");
            grid.style.cssText = "flex:1 1 auto;min-height:0;aspect-ratio:16/9;display:grid;gap:2px;background:#000;";
            const empty = document.createElement("div");
            empty.textContent = "run the workflow to load clips";
            empty.style.cssText = "margin:auto;font:11px monospace;color:#777;";
            grid.appendChild(empty);

            const notesBar = document.createElement("div");
            notesBar.style.cssText =
                "display:none;flex:none;padding:3px 8px;font:10px monospace;color:#111;background:#ffb454;";

            // ---------- shared controls ----------
            const controls = document.createElement("div");
            controls.style.cssText =
                `display:flex;align-items:center;gap:8px;flex:none;height:${CONTROLS_H - 2}px;` +
                "padding:0 8px;background:#1c1c1c;";
            const playBtn = document.createElement("div");
            playBtn.textContent = "⏸";
            playBtn.title = "Play / pause all";
            playBtn.style.cssText =
                "font-size:15px;color:#fff;cursor:pointer;width:20px;text-align:center;flex:none;";
            const seek = document.createElement("input");
            seek.type = "range"; seek.min = "0"; seek.max = "1000"; seek.value = "0";
            seek.style.cssText = `flex:1;min-width:0;cursor:pointer;accent-color:${BRAND_YELLOW};`;
            const timeLbl = document.createElement("div");
            timeLbl.textContent = "0.00s";
            timeLbl.style.cssText =
                "font:10px monospace;color:#aaa;flex:none;min-width:44px;text-align:right;";
            controls.append(playBtn, seek, timeLbl);

            container.append(grid, notesBar, controls);
            forwardWheelToCanvas(container);
            for (const el of [container, seek]) el.addEventListener("pointerdown", (e) => e.stopPropagation());

            // the longest clip drives the shared timeline; shorter ones loop under it
            const master = () => {
                let best = null;
                for (const v of st.videos) {
                    if (Number.isFinite(v.duration) && (!best || v.duration > best.duration)) best = v;
                }
                return best ?? st.videos[0];
            };

            const setPlaying = (play) => {
                for (const v of st.videos) play ? v.play().catch(() => {}) : v.pause();
                playBtn.textContent = play ? "⏸" : "▶";
            };
            playBtn.addEventListener("click", () => setPlaying(master()?.paused ?? true));

            const seekAll = (t) => {
                for (const v of st.videos) {
                    const d = v.duration;
                    if (Number.isFinite(d) && d > 0) v.currentTime = t % d;
                }
            };
            let seeking = false;
            const onSeek = () => {
                const m = master();
                if (!m || !Number.isFinite(m.duration)) return;
                const t = (Number(seek.value) / 1000) * m.duration;
                seekAll(t);
                timeLbl.textContent = `${t.toFixed(2)}s`;
            };
            seek.addEventListener("input", () => { seeking = true; onSeek(); });
            seek.addEventListener("change", () => { seeking = false; onSeek(); });

            const tick = setInterval(() => {
                const m = master();
                if (!m || !Number.isFinite(m.duration) || m.duration <= 0) return;
                if (!seeking) {
                    seek.value = String(Math.round((m.currentTime / m.duration) * 1000));
                    timeLbl.textContent = `${m.currentTime.toFixed(2)}s`;
                }
                for (const v of st.videos) {
                    if (v === m || !Number.isFinite(v.duration) || v.duration <= 0) continue;
                    const want = m.currentTime % v.duration;
                    if (Math.abs(v.currentTime - want) > 0.08) v.currentTime = want;
                }
            }, 250);
            const onRemoved = node.onRemoved;
            node.onRemoved = function () {
                clearInterval(tick);
                for (const v of st.videos) { v.pause(); v.removeAttribute("src"); v.load(); }
                onRemoved?.apply(this, arguments);
            };

            const layout = () => {
                const n = st.focus >= 0 ? 1 : st.clips.length;
                st.cols = n <= 1 ? 1 : 2;
                st.rows = Math.ceil(n / st.cols);
                grid.style.gridTemplateColumns = `repeat(${st.cols}, 1fr)`;
                grid.style.gridTemplateRows = `repeat(${st.rows}, 1fr)`;
                st.tiles?.forEach((t, i) => {
                    t.style.display = st.focus < 0 || st.focus === i ? "block" : "none";
                    t.style.outline = st.focus === i ? `2px solid ${BRAND_YELLOW}` : "none";
                });
                grid.style.aspectRatio = `${st.cols} / ${Math.max(st.rows, 1) * st.aspect}`;
                resizeNode();
            };

            const setAudible = (i) => {
                st.audible = st.audible === i ? -1 : i;
                st.videos.forEach((v, k) => (v.muted = k !== st.audible));
                st.speakers?.forEach((s, k) => {
                    if (s) s.textContent = k === st.audible ? "🔊" : "🔇";
                });
            };

            const build = (data) => {
                for (const v of st.videos) { v.pause(); v.removeAttribute("src"); v.load(); }
                grid.innerHTML = "";
                st.clips = data.clips || [];
                st.videos = []; st.tiles = []; st.speakers = [];
                st.focus = -1; st.audible = -1;
                const first = st.clips[0];
                st.aspect = first ? first.height / first.width : 9 / 16;

                st.clips.forEach((c, i) => {
                    const tile = document.createElement("div");
                    tile.style.cssText = "position:relative;min-width:0;min-height:0;cursor:zoom-in;background:#000;";
                    tile.title = "Click to enlarge / back to grid";
                    const v = document.createElement("video");
                    v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
                    v.src = viewUrl(c.video);
                    v.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;";
                    const label = document.createElement("div");
                    const secs = data.fps ? (c.frames / data.fps).toFixed(1) : "?";
                    label.textContent = `${c.label} · ${c.width}×${c.height} · ${secs}s`;
                    label.style.cssText =
                        "position:absolute;top:3px;left:4px;padding:1px 6px;font:10px monospace;color:#fff;" +
                        "background:rgba(0,0,0,.6);border-radius:3px;pointer-events:none;max-width:85%;" +
                        "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
                    tile.append(v, label);

                    let speaker = null;
                    if (c.has_audio) {
                        speaker = document.createElement("div");
                        speaker.textContent = "🔇";
                        speaker.title = "Hear this clip (only one plays at a time)";
                        speaker.style.cssText =
                            "position:absolute;bottom:4px;right:4px;padding:1px 5px;font-size:13px;" +
                            "background:rgba(0,0,0,.6);border-radius:3px;cursor:pointer;z-index:2;";
                        speaker.addEventListener("click", (e) => { e.stopPropagation(); setAudible(i); });
                        tile.appendChild(speaker);
                    }

                    tile.addEventListener("click", () => {
                        st.focus = st.focus === i ? -1 : i;
                        tile.style.cursor = st.focus === i ? "zoom-out" : "zoom-in";
                        layout();
                    });
                    v.addEventListener("loadedmetadata", () => { if (i === 0) resizeNode(); });

                    grid.appendChild(tile);
                    st.videos.push(v); st.tiles.push(tile); st.speakers.push(speaker);
                });

                const notes = data.notes || [];
                notesBar.style.display = notes.length ? "block" : "none";
                notesBar.textContent = notes.map((n) => `⚠ ${n}`).join("  ·  ");
                playBtn.textContent = "⏸";
                layout();
            };

            // ---------- node sizing (defensive, same rules as the comparer) ----------
            const widget = node.addDOMWidget("video_grid", "preview", container, {
                serialize: false, hideOnZoom: false,
            });
            widget.computeSize = (width) => {
                const w = Number(width) || node.size?.[0] || 480;
                const aspect = Number(st.aspect) || 9 / 16;
                const tileW = w / (st.cols || 1);
                const notesH = notesBar.style.display === "none" ? 0 : 18;
                const h = tileW * aspect * (st.rows || 1) + CONTROLS_H + notesH + 8;
                return [w, Math.max(120, Number.isFinite(h) ? h : 320)];
            };
            const resizeNode = () => {
                try {
                    const h = node.computeSize()[1];
                    if (Number.isFinite(h)) node.setSize([node.size[0], h]);
                    node.graph?.setDirtyCanvas(true, true);
                } catch (e) {
                    console.warn("[aijigyasa] grid resize failed", e);
                }
            };
            const initH = node.computeSize()[1];
            node.setSize([480, Number.isFinite(initH) ? initH : 320]);

            node._vgBuild = build;
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            onExecuted?.apply(this, arguments);
            const data = message?.video_grid?.[0];
            if (data && this._vgBuild) this._vgBuild(data);
        };
    },
});
