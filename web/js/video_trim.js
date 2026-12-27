import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

function forwardWheelToCanvas(el) {
    el.addEventListener("wheel", (e) => {
        e.preventDefault();
        e.stopPropagation();
        app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", {
            clientX: e.clientX, clientY: e.clientY,
            deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode,
            ctrlKey: e.ctrlKey, metaKey: e.metaKey,
            shiftKey: e.shiftKey, altKey: e.altKey,
            bubbles: true, cancelable: true,
        }));
    }, { passive: false });
}

function viewUrl(v) {
    const params = new URLSearchParams({
        filename: v.filename,
        subfolder: v.subfolder || "",
        type: v.type || "temp",
        rand: Math.random(),
    });
    return api.apiURL(`/view?${params.toString()}`);
}

app.registerExtension({
    name: "aijigyasa.VideoTrim",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AijigyasaVideoTrim") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;

            const state = {
                total: 0,
                fps: 16,
                start: 0,
                end: 0,
                hasAudio: false,
            };

            // ---------- DOM ----------
            const container = document.createElement("div");
            container.style.cssText =
                "position:relative;width:100%;height:100%;display:flex;flex-direction:column;" +
                "background:#111;border-radius:4px;overflow:hidden;user-select:none;";

            const videoWrap = document.createElement("div");
            videoWrap.style.cssText = "position:relative;flex:1 1 auto;min-height:0;aspect-ratio:16/9;";
            const video = document.createElement("video");
            video.muted = true;
            video.loop = false;
            video.autoplay = true;
            video.playsInline = true;
            video.style.cssText =
                "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;";
            videoWrap.appendChild(video);

            const info = document.createElement("div");
            info.style.cssText =
                "position:absolute;top:4px;left:6px;padding:1px 7px;font:11px monospace;" +
                "color:#fff;background:rgba(0,0,0,.55);border-radius:3px;pointer-events:none;";
            info.textContent = "run the workflow to load preview";
            videoWrap.appendChild(info);

            const muteBtn = document.createElement("div");
            muteBtn.textContent = "🔇";
            muteBtn.title = "Toggle audio";
            muteBtn.style.cssText =
                "position:absolute;bottom:6px;right:6px;padding:2px 6px;font-size:14px;" +
                "background:rgba(0,0,0,.55);border-radius:3px;cursor:pointer;display:none;z-index:2;";
            muteBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
            muteBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                video.muted = !video.muted;
                muteBtn.textContent = video.muted ? "🔇" : "🔊";
            });
            videoWrap.appendChild(muteBtn);

            // ---------- trim bar ----------
            const bar = document.createElement("div");
            bar.style.cssText =
                "position:relative;height:26px;margin:6px 8px 8px 8px;border-radius:4px;" +
                "background:#2a2a2a;cursor:pointer;flex:none;";

            const kept = document.createElement("div");
            kept.style.cssText =
                "position:absolute;top:0;bottom:0;background:rgba(80,160,255,.35);" +
                "border-top:2px solid #58a6ff;border-bottom:2px solid #58a6ff;pointer-events:none;";

            const playhead = document.createElement("div");
            playhead.style.cssText =
                "position:absolute;top:0;bottom:0;width:2px;background:#fff;pointer-events:none;";

            const handleCss =
                "position:absolute;top:-2px;bottom:-2px;width:10px;background:#58a6ff;" +
                "border-radius:3px;cursor:ew-resize;z-index:2;";
            const handleL = document.createElement("div");
            const handleR = document.createElement("div");
            handleL.style.cssText = handleCss;
            handleR.style.cssText = handleCss;

            bar.append(kept, playhead, handleL, handleR);
            container.append(videoWrap, bar);
            forwardWheelToCanvas(container);

            // ---------- widget wiring ----------
            const wStart = node.widgets?.find((w) => w.name === "start_frame");
            const wEnd = node.widgets?.find((w) => w.name === "end_frame");

            const frameToX = (f) =>
                state.total > 1 ? (f / (state.total - 1)) * bar.clientWidth : 0;
            const xToFrame = (x) => {
                if (state.total < 2) return 0;
                const r = Math.min(1, Math.max(0, x / bar.clientWidth));
                return Math.round(r * (state.total - 1));
            };

            const layout = () => {
                const xL = frameToX(state.start);
                const xR = frameToX(state.end);
                kept.style.left = `${xL}px`;
                kept.style.width = `${Math.max(0, xR - xL)}px`;
                handleL.style.left = `${xL - 5}px`;
                handleR.style.left = `${xR - 5}px`;
                const s = (state.start / state.fps).toFixed(2);
                const e = ((state.end + 1) / state.fps).toFixed(2);
                info.textContent = state.total
                    ? `frames ${state.start}-${state.end} / ${state.total - 1}  (${s}s → ${e}s)`
                    : "run the workflow to load preview";
            };

            const syncWidgets = () => {
                if (wStart) wStart.value = state.start;
                if (wEnd) wEnd.value = state.end;
                node.graph?.setDirtyCanvas(true, false);
            };

            const startTime = () => state.start / state.fps;
            const endTime = () => (state.end + 1) / state.fps;

            const clampPlayback = () => {
                if (!video.src || !state.total) return;
                if (video.currentTime < startTime() - 0.05 || video.currentTime >= endTime()) {
                    video.currentTime = startTime();
                }
            };
            video.addEventListener("timeupdate", () => {
                if (!state.total) return;
                if (video.currentTime >= endTime()) {
                    video.currentTime = startTime();
                    video.play().catch(() => {});
                }
                const dur = Math.max(0.001, video.duration || 1);
                playhead.style.left = `${(video.currentTime / dur) * bar.clientWidth}px`;
            });
            video.addEventListener("ended", () => {
                video.currentTime = startTime();
                video.play().catch(() => {});
            });

            // drag handles / seek
            let drag = null; // "L" | "R" | "seek"
            const onMove = (e) => {
                if (!drag || !state.total) return;
                const x = e.clientX - bar.getBoundingClientRect().left;
                const f = xToFrame(x);
                if (drag === "L") state.start = Math.min(f, state.end);
                else if (drag === "R") state.end = Math.max(f, state.start);
                else if (drag === "seek") {
                    const dur = video.duration || state.total / state.fps;
                    video.currentTime = Math.min(1, Math.max(0, x / bar.clientWidth)) * dur;
                }
                if (drag !== "seek") {
                    syncWidgets();
                    clampPlayback();
                }
                layout();
            };
            const begin = (which) => (e) => {
                drag = which;
                e.stopPropagation();
                bar.setPointerCapture?.(e.pointerId);
                onMove(e);
            };
            handleL.addEventListener("pointerdown", begin("L"));
            handleR.addEventListener("pointerdown", begin("R"));
            bar.addEventListener("pointerdown", (e) => {
                if (e.target === handleL || e.target === handleR) return;
                begin("seek")(e);
            });
            bar.addEventListener("pointermove", onMove);
            const endDrag = () => (drag = null);
            bar.addEventListener("pointerup", endDrag);
            bar.addEventListener("pointerleave", () => { if (drag) drag = null; });

            videoWrap.addEventListener("dblclick", () => {
                video.paused ? video.play().catch(() => {}) : video.pause();
            });

            // ---------- node sizing (defensive, same as comparer) ----------
            const widget = node.addDOMWidget("video_trim", "preview", container, {
                serialize: false,
                hideOnZoom: false,
            });
            node._vtAspect = 9 / 16;
            const BAR_EXTRA = 40;
            widget.computeSize = (width) => {
                const w = Number(width) || node.size?.[0] || 360;
                const aspect = Number(node._vtAspect) || 9 / 16;
                return [w, Math.max(100, w * aspect + BAR_EXTRA)];
            };
            video.addEventListener("loadedmetadata", () => {
                try {
                    if (!video.videoWidth || !video.videoHeight) return;
                    node._vtAspect = video.videoHeight / video.videoWidth;
                    videoWrap.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
                    const h = node.computeSize()[1];
                    if (Number.isFinite(h)) node.setSize([node.size[0], h]);
                    node.graph?.setDirtyCanvas(true, true);
                    layout();
                } catch (e) {
                    console.warn("[aijigyasa] trim resize failed", e);
                }
            });
            const initH = node.computeSize()[1];
            node.setSize([360, Number.isFinite(initH) ? initH : 320]);

            node._vtUpdate = (data) => {
                state.total = data.total_frames || 0;
                state.fps = Number(data.fps) || 16;
                state.hasAudio = !!data.has_audio;
                state.start = Math.min(data.start ?? 0, Math.max(0, state.total - 1));
                state.end = data.end >= 0 ? Math.min(data.end, state.total - 1)
                                          : Math.max(0, state.total - 1);
                muteBtn.style.display = state.hasAudio ? "block" : "none";
                muteBtn.textContent = "🔇";
                video.muted = true;
                video.src = viewUrl(data.video);
                video.play().catch(() => {});
                syncWidgets();
                layout();
            };
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            onExecuted?.apply(this, arguments);
            const data = message?.video_trim?.[0];
            if (data && this._vtUpdate) this._vtUpdate(data);
        };
    },
});
