import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

// Realtime color grade preview: the video shows the ungraded clip and an SVG
// filter chain replicates the Python grade (see nodes/color_grade.py — the
// operation order must stay in sync: temperature/tint -> saturation ->
// brightness -> contrast -> gamma).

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

let uid = 0;

app.registerExtension({
    name: "aijigyasa.ColorGrade",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AijigyasaColorGrade") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;
            const filterId = `aij-grade-${++uid}`;

            const container = document.createElement("div");
            container.style.cssText =
                "position:relative;width:100%;height:100%;overflow:hidden;" +
                "background:#111;border-radius:4px;user-select:none;";

            // hidden SVG holding the live filter chain
            const SVG_NS = "http://www.w3.org/2000/svg";
            const svg = document.createElementNS(SVG_NS, "svg");
            svg.setAttribute("width", "0");
            svg.setAttribute("height", "0");
            svg.style.position = "absolute";
            const filter = document.createElementNS(SVG_NS, "filter");
            filter.setAttribute("id", filterId);
            filter.setAttribute("color-interpolation-filters", "sRGB");

            const feTemp = document.createElementNS(SVG_NS, "feColorMatrix");
            feTemp.setAttribute("type", "matrix");
            const feSat = document.createElementNS(SVG_NS, "feColorMatrix");
            feSat.setAttribute("type", "saturate");
            const feBC = document.createElementNS(SVG_NS, "feColorMatrix");
            feBC.setAttribute("type", "matrix");
            const feGamma = document.createElementNS(SVG_NS, "feComponentTransfer");
            for (const ch of ["feFuncR", "feFuncG", "feFuncB"]) {
                const fn = document.createElementNS(SVG_NS, ch);
                fn.setAttribute("type", "gamma");
                fn.setAttribute("amplitude", "1");
                fn.setAttribute("offset", "0");
                fn.setAttribute("exponent", "1");
                feGamma.appendChild(fn);
            }
            filter.append(feTemp, feSat, feBC, feGamma);
            svg.appendChild(filter);

            const video = document.createElement("video");
            video.muted = true;
            video.loop = true;
            video.autoplay = true;
            video.playsInline = true;
            video.style.cssText =
                "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;";
            video.style.filter = `url(#${filterId})`;

            // hold-to-see-original
            const origBtn = document.createElement("div");
            origBtn.textContent = "hold: original";
            origBtn.style.cssText =
                "position:absolute;bottom:6px;left:6px;padding:2px 8px;font:11px monospace;" +
                "color:#fff;background:rgba(0,0,0,.55);border-radius:3px;cursor:pointer;z-index:2;";
            origBtn.addEventListener("pointerdown", (e) => {
                e.stopPropagation();
                video.style.filter = "none";
            });
            const restore = () => (video.style.filter = `url(#${filterId})`);
            origBtn.addEventListener("pointerup", restore);
            origBtn.addEventListener("pointerleave", restore);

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
            container.append(svg, video, origBtn, muteBtn);
            forwardWheelToCanvas(container);
            container.addEventListener("dblclick", () => {
                video.paused ? video.play().catch(() => {}) : video.pause();
            });

            const getW = (name, dflt) => {
                const w = node.widgets?.find((x) => x.name === name);
                const v = Number(w?.value);
                return Number.isFinite(v) ? v : dflt;
            };

            let lastKey = "";
            const updateFilter = () => {
                const t = getW("temperature", 0);
                const g = getW("tint", 0);
                const s = getW("saturation", 100);
                const b = getW("brightness", 0);
                const c = getW("contrast", 0);
                const gm = getW("gamma", 1);
                const key = [t, g, s, b, c, gm].join(",");
                if (key === lastKey) return;
                lastKey = key;

                const rT = 1 + t / 200, gT = 1 + g / 200, bT = 1 - t / 200;
                feTemp.setAttribute("values",
                    `${rT} 0 0 0 0  0 ${gT} 0 0 0  0 0 ${bT} 0 0  0 0 0 1 0`);
                feSat.setAttribute("values", String(Math.max(0, s / 100)));
                // x' = ((x*(1+b/100)) - 0.5)*(1+c/100) + 0.5
                const m = (1 + b / 100) * (1 + c / 100);
                const o = 0.5 * (1 - (1 + c / 100));
                feBC.setAttribute("values",
                    `${m} 0 0 0 ${o}  0 ${m} 0 0 ${o}  0 0 ${m} 0 ${o}  0 0 0 1 0`);
                const exp = 1 / Math.max(0.01, gm);
                for (const fn of feGamma.children) fn.setAttribute("exponent", String(exp));
            };
            updateFilter();
            // poll widget values — catches slider drags, typed values, and undo
            const poll = setInterval(updateFilter, 100);
            const onRemoved = node.onRemoved;
            node.onRemoved = function () {
                clearInterval(poll);
                onRemoved?.apply(this, arguments);
            };

            const widget = node.addDOMWidget("color_grade", "preview", container, {
                serialize: false,
                hideOnZoom: false,
            });
            node._cgAspect = 9 / 16;
            widget.computeSize = (width) => {
                const w = Number(width) || node.size?.[0] || 360;
                const aspect = Number(node._cgAspect) || 9 / 16;
                return [w, Math.max(60, w * aspect + 8)];
            };
            video.addEventListener("loadedmetadata", () => {
                try {
                    if (!video.videoWidth || !video.videoHeight) return;
                    node._cgAspect = video.videoHeight / video.videoWidth;
                    container.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
                    const h = node.computeSize()[1];
                    if (Number.isFinite(h)) node.setSize([node.size[0], h]);
                    node.graph?.setDirtyCanvas(true, true);
                } catch (e) {
                    console.warn("[aijigyasa] grade resize failed", e);
                }
            });
            const initH = node.computeSize()[1];
            node.setSize([380, Number.isFinite(initH) ? initH : 300]);

            node._cgUpdate = (data) => {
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
            const data = message?.color_grade?.[0];
            if (data && this._cgUpdate) this._cgUpdate(data);
        };
    },
});
