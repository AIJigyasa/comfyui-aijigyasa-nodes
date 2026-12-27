import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

function forwardWheelToCanvas(el) {
    // let the graph zoom when scrolling over the widget, like any other node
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
    name: "aijigyasa.VideoCompare",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AijigyasaVideoCompare") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);

            const container = document.createElement("div");
            container.style.cssText =
                "position:relative;width:100%;height:100%;display:flex;flex-direction:column;" +
                "background:#111;border-radius:4px;overflow:hidden;user-select:none;";

            // ---------- video area (wipe compare) ----------
            const videoWrap = document.createElement("div");
            videoWrap.style.cssText =
                "position:relative;flex:1 1 auto;min-height:0;aspect-ratio:16/9;cursor:ew-resize;";

            const videoA = document.createElement("video");
            const videoB = document.createElement("video");
            for (const v of [videoA, videoB]) {
                v.muted = true;
                v.loop = true;
                v.autoplay = true;
                v.playsInline = true;
                v.style.cssText =
                    "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;";
            }

            const divider = document.createElement("div");
            divider.style.cssText =
                "position:absolute;top:0;bottom:0;width:2px;background:#fff;" +
                "box-shadow:0 0 4px rgba(0,0,0,.8);left:50%;pointer-events:none;";

            const labelA = document.createElement("div");
            const labelB = document.createElement("div");
            labelA.textContent = "A";
            labelB.textContent = "B";
            const labelCss =
                "position:absolute;top:4px;padding:1px 7px;font:12px monospace;" +
                "color:#fff;background:rgba(0,0,0,.55);border-radius:3px;pointer-events:none;";
            labelA.style.cssText = labelCss + "left:6px;";
            labelB.style.cssText = labelCss + "right:6px;";

            videoWrap.append(videoA, videoB, divider, labelA, labelB);

            let split = 0.5;
            const applySplit = () => {
                videoB.style.clipPath = `inset(0 0 0 ${split * 100}%)`;
                divider.style.left = `${split * 100}%`;
            };
            applySplit();

            let dragging = false;
            const updateFromEvent = (e) => {
                const r = videoWrap.getBoundingClientRect();
                split = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
                applySplit();
            };
            videoWrap.addEventListener("pointerdown", (e) => {
                dragging = true;
                videoWrap.setPointerCapture(e.pointerId);
                updateFromEvent(e);
            });
            videoWrap.addEventListener("pointermove", (e) => {
                if (dragging || e.buttons === 0) updateFromEvent(e);
            });
            videoWrap.addEventListener("pointerup", () => (dragging = false));

            // ---------- controls bar ----------
            const controls = document.createElement("div");
            controls.style.cssText =
                "display:flex;align-items:center;gap:8px;flex:none;height:28px;" +
                "padding:0 8px;background:#1c1c1c;";

            const playBtn = document.createElement("div");
            playBtn.textContent = "⏸";
            playBtn.title = "Play / pause";
            playBtn.style.cssText =
                "font-size:15px;color:#fff;cursor:pointer;width:20px;text-align:center;flex:none;";

            const seek = document.createElement("input");
            seek.type = "range";
            seek.min = "0";
            seek.max = "1000";
            seek.value = "0";
            seek.style.cssText = "flex:1;min-width:0;cursor:pointer;accent-color:#58a6ff;";

            const timeLbl = document.createElement("div");
            timeLbl.textContent = "0.00s";
            timeLbl.style.cssText =
                "font:10px monospace;color:#aaa;flex:none;min-width:44px;text-align:right;";

            const muteBtn = document.createElement("div");
            muteBtn.textContent = "🔇";
            muteBtn.title = "Toggle audio";
            muteBtn.style.cssText =
                "font-size:14px;cursor:pointer;flex:none;display:none;";
            muteBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                videoA.muted = !videoA.muted;
                videoB.muted = true; // only A carries the sound to avoid doubling
                muteBtn.textContent = videoA.muted ? "🔇" : "🔊";
            });

            controls.append(playBtn, seek, timeLbl, muteBtn);
            for (const el of [controls, seek, playBtn, muteBtn]) {
                el.addEventListener("pointerdown", (e) => e.stopPropagation());
            }

            const setPlaying = (play) => {
                if (play) {
                    videoA.play().catch(() => {});
                    videoB.play().catch(() => {});
                } else {
                    videoA.pause();
                    videoB.pause();
                }
                playBtn.textContent = play ? "⏸" : "▶";
            };
            playBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                setPlaying(videoA.paused);
            });
            videoWrap.addEventListener("dblclick", () => setPlaying(videoA.paused));

            let seeking = false;
            const seekTo = () => {
                const dur = videoA.duration;
                if (!Number.isFinite(dur) || dur <= 0) return;
                const t = (Number(seek.value) / 1000) * dur;
                videoA.currentTime = t;
                videoB.currentTime = t;
                timeLbl.textContent = `${t.toFixed(2)}s`;
            };
            seek.addEventListener("input", () => { seeking = true; seekTo(); });
            seek.addEventListener("change", () => { seeking = false; seekTo(); });

            videoA.addEventListener("timeupdate", () => {
                const dur = videoA.duration;
                if (seeking || !Number.isFinite(dur) || dur <= 0) return;
                seek.value = String(Math.round((videoA.currentTime / dur) * 1000));
                timeLbl.textContent = `${videoA.currentTime.toFixed(2)}s`;
            });

            container.append(videoWrap, controls);
            forwardWheelToCanvas(container);

            // keep the two videos in sync
            setInterval(() => {
                if (!videoA.src || !videoB.src) return;
                if (Math.abs(videoA.currentTime - videoB.currentTime) > 0.08) {
                    videoB.currentTime = videoA.currentTime;
                }
            }, 500);

            // ---------- node sizing (defensive) ----------
            const widget = this.addDOMWidget("video_compare", "preview", container, {
                serialize: false,
                hideOnZoom: false,
            });
            this._vcAspect = 9 / 16; // height/width, updated when video loads
            const CONTROLS_EXTRA = 36;
            widget.computeSize = (width) => {
                const w = Number(width) || this.size?.[0] || 360;
                const aspect = Number(this._vcAspect) || 9 / 16;
                return [w, Math.max(80, w * aspect + CONTROLS_EXTRA)];
            };

            videoA.addEventListener("loadedmetadata", () => {
                try {
                    if (!videoA.videoWidth || !videoA.videoHeight) return;
                    this._vcAspect = videoA.videoHeight / videoA.videoWidth;
                    videoWrap.style.aspectRatio = `${videoA.videoWidth} / ${videoA.videoHeight}`;
                    const h = this.computeSize()[1];
                    if (Number.isFinite(h)) this.setSize([this.size[0], h]);
                    this.graph?.setDirtyCanvas(true, true);
                } catch (e) {
                    console.warn("[aijigyasa] video resize failed", e);
                }
            });

            this._vcVideos = { videoA, videoB, muteBtn, setPlaying };
            const initH = this.computeSize()[1];
            this.setSize([360, Number.isFinite(initH) ? initH : 300]);
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            onExecuted?.apply(this, arguments);
            const data = message?.video_compare?.[0];
            if (!data || !this._vcVideos) return;
            const { videoA, videoB, muteBtn, setPlaying } = this._vcVideos;
            videoA.muted = true;
            videoB.muted = true;
            if (muteBtn) {
                muteBtn.style.display = data.has_audio ? "block" : "none";
                muteBtn.textContent = "🔇";
            }
            videoA.src = viewUrl(data.a);
            videoB.src = viewUrl(data.b);
            setPlaying(true);
        };
    },
});
