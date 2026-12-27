import { app } from "../../../scripts/app.js";

app.registerExtension({
    name: "aijigyasa.VideoGateway",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AijigyasaVideoGateway") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;
            node._gwState = { active: 0, next: 1, gateCount: 3 };

            node.addWidget("button", "+ add combine", null, () => {
                try {
                    const combineType = LiteGraph.registered_node_types["VHS_VideoCombine"]
                        ? "VHS_VideoCombine"
                        : null;
                    if (!combineType) {
                        alert("VHS Video Combine not found. Install ComfyUI-VideoHelperSuite, " +
                              "or wire your own video output nodes to the gates.");
                        return;
                    }
                    // first gate whose images output is unconnected
                    let gate = -1;
                    for (let g = 0; g < 4; g++) {
                        const slot = node.outputs?.findIndex((o) => o.name === `images_${g + 1}`);
                        if (slot >= 0 && !(node.outputs[slot].links?.length)) { gate = g; break; }
                    }
                    if (gate < 0) {
                        alert("All 4 gates already connected.");
                        return;
                    }
                    const combine = LiteGraph.createNode(combineType);
                    combine.pos = [
                        node.pos[0] + node.size[0] + 80,
                        node.pos[1] + gate * (combine.size?.[1] ?? 260) + gate * 40,
                    ];
                    node.graph.add(combine);
                    const imgSlot = node.outputs.findIndex((o) => o.name === `images_${gate + 1}`);
                    const audSlot = node.outputs.findIndex((o) => o.name === `audio_${gate + 1}`);
                    const cImg = combine.inputs?.findIndex((i) => i.name === "images");
                    const cAud = combine.inputs?.findIndex((i) => i.name === "audio");
                    if (imgSlot >= 0 && cImg >= 0) node.connect(imgSlot, combine, cImg);
                    if (audSlot >= 0 && cAud >= 0) node.connect(audSlot, combine, cAud);
                    node.graph.setDirtyCanvas(true, true);
                } catch (e) {
                    console.warn("[aijigyasa] add combine failed", e);
                }
            });

            const onDrawForeground = node.onDrawForeground;
            node.onDrawForeground = function (ctx) {
                onDrawForeground?.apply(this, arguments);
                if (this.flags?.collapsed) return;
                const st = this._gwState;
                if (!st) return;
                try {
                    for (let g = 0; g < 4; g++) {
                        const slot = this.outputs?.findIndex((o) => o.name === `images_${g + 1}`);
                        if (slot < 0) continue;
                        const pos = this.getConnectionPos(false, slot);
                        const x = pos[0] - this.pos[0] - 16;
                        const y = pos[1] - this.pos[1];
                        if (g + 1 === st.next) {
                            ctx.fillStyle = "#58ff8a";
                            ctx.beginPath();
                            ctx.arc(x, y, 5, 0, Math.PI * 2);
                            ctx.fill();
                            ctx.fillStyle = "#58ff8a";
                            ctx.font = "10px monospace";
                            ctx.textAlign = "right";
                            ctx.fillText("next", x - 8, y + 3);
                        } else if (g + 1 === st.active) {
                            ctx.strokeStyle = "#58a6ff";
                            ctx.lineWidth = 2;
                            ctx.beginPath();
                            ctx.arc(x, y, 5, 0, Math.PI * 2);
                            ctx.stroke();
                        }
                    }
                } catch (e) { /* drawing must never break the node */ }
            };
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            onExecuted?.apply(this, arguments);
            const data = message?.video_gateway?.[0];
            if (!data) return;
            this._gwState = {
                active: data.active ?? 0,
                next: data.next ?? 1,
                gateCount: data.gate_count ?? 3,
            };
            this.graph?.setDirtyCanvas(true, false);
        };
    },
});
