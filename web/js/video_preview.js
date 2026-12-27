import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

// Generic looping video preview used by Concat and Freeze Frame nodes.
const NODE_NAMES = ["AijigyasaVideoConcat", "AijigyasaFreezeFrame"];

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
    name: "aijigyasa.VideoPreview",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (!NODE_NAMES.includes(nodeData.name)) return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;

            const container = document.createElement("div");
            container.style.cssText =
                "position:relative;width:100%;height:100%;overflow:hidden;" +
                "background:#111;border-radius:4px;user-select:none;";

            const video = document.createElement("video");
            video.muted = true;
            video.loop = true;
            video.autoplay = true;
            video.playsInline = true;
            video.style.cssText =
                "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;";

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

            // gives the player its height in Nodes 2.0, which ignores computeSize
            container.style.aspectRatio = "16 / 9";
            container.append(video, muteBtn);
            forwardWheelToCanvas(container);
            container.addEventListener("dblclick", () => {
                video.paused ? video.play().catch(() => {}) : video.pause();
            });

            const widget = node.addDOMWidget("video_preview", "preview", container, {
                serialize: false,
                hideOnZoom: false,
            });
            node._vpAspect = 9 / 16;
            widget.computeSize = (width) => {
                const w = Number(width) || node.size?.[0] || 360;
                const aspect = Number(node._vpAspect) || 9 / 16;
                return [w, Math.max(60, w * aspect + 8)];
            };
            video.addEventListener("loadedmetadata", () => {
                try {
                    if (!video.videoWidth || !video.videoHeight) return;
                    node._vpAspect = video.videoHeight / video.videoWidth;
                    container.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
                    const h = node.computeSize()[1];
                    if (Number.isFinite(h)) node.setSize([node.size[0], h]);
                    node.graph?.setDirtyCanvas(true, true);
                } catch (e) {
                    console.warn("[aijigyasa] preview resize failed", e);
                }
            });
            const initH = node.computeSize()[1];
            node.setSize([360, Number.isFinite(initH) ? initH : 300]);

            node._vpUpdate = (data) => {
                muteBtn.style.display = data.has_audio ? "block" : "none";
                muteBtn.textContent = "🔇";
                video.muted = true;
                video.src = viewUrl(data.video);
                video.play().catch(() => {});
            };
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            onExecuted?.apply(this, arguments);
            const data = message?.video_preview?.[0];
            if (data && this._vpUpdate) this._vpUpdate(data);
        };
    },
});
