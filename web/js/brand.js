import { app } from "../../../scripts/app.js";

// One place for the pack's look. Every node whose Python CATEGORY starts with
// ROOT_CATEGORY is styled automatically, so a new node inherits it for free.
// JS-only nodes (Group Switch) call brandNodeType() themselves.

export const ROOT_CATEGORY = "🟡 AI Jigyasa";
export const BRAND_YELLOW = "#F5C518";
const TITLE_COLOR = "#1d1d1d";
const BODY_COLOR = "#2a2a2a";

const logo = new Image();
logo.src = new URL("./logo.png", import.meta.url).href;

function isSelected(node) {
    if (node.is_selected !== undefined) return !!node.is_selected;
    return !!app.canvas?.selected_nodes?.[node.id];
}

function drawBrand(node, ctx) {
    if (node.flags?.collapsed) return;
    const titleH = LiteGraph.NODE_TITLE_HEIGHT ?? 30;
    const [w, h] = node.size;

    const s = Math.round(titleH * 0.6);
    if (logo.complete && logo.naturalWidth) {
        ctx.drawImage(logo, w - s - 8, -titleH + (titleH - s) / 2, s, s);
    }

    // title-bar buttons sit left of the logo; their rects are kept for onMouseDown
    const buttons = node.aijTitleButtons?.() ?? [];
    node.__aijBtnRects = [];
    let bx = w - s - 8 - 6;
    // drawn right-to-left, so reverse to match the DOM order of the Vue renderer
    for (const b of [...buttons].reverse()) {
        const bw = 20;
        bx -= bw;
        const by = -titleH + (titleH - bw) / 2;
        ctx.save();
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(bx, by, bw, bw, 4); else ctx.rect(bx, by, bw, bw);
        ctx.fill();
        ctx.fillStyle = b.color ?? "#ddd";
        ctx.font = "bold 13px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(b.icon, bx + bw / 2, by + bw / 2 + 1);
        ctx.restore();
        node.__aijBtnRects.push({ b, x: bx, y: by, w: bw, h: bw });
        bx -= 4;
    }

    if (isSelected(node)) {
        const pad = 3;
        const r = (LiteGraph.ROUND_RADIUS ?? 8) + pad;
        ctx.save();
        ctx.strokeStyle = BRAND_YELLOW;
        ctx.lineWidth = 2;
        ctx.beginPath();
        const x = -pad, y = -titleH - pad, rw = w + pad * 2, rh = h + titleH + pad * 2;
        if (ctx.roundRect) ctx.roundRect(x, y, rw, rh, r);
        else ctx.rect(x, y, rw, rh);
        ctx.stroke();
        ctx.restore();
    }
}

export function brandNodeType(nodeType) {
    if (nodeType.prototype.__aijBranded) return;
    nodeType.prototype.__aijBranded = true;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const ret = onNodeCreated?.apply(this, arguments);
        // a colour saved in the workflow or picked by the user wins
        if (!this.color) this.color = TITLE_COLOR;
        if (!this.bgcolor) this.bgcolor = BODY_COLOR;
        return ret;
    };

    const onMouseDown = nodeType.prototype.onMouseDown;
    nodeType.prototype.onMouseDown = function (e, pos) {
        for (const r of this.__aijBtnRects ?? []) {
            if (pos[0] >= r.x && pos[0] <= r.x + r.w && pos[1] >= r.y && pos[1] <= r.y + r.h) {
                r.b.onClick(e);
                return true;
            }
        }
        return onMouseDown?.apply(this, arguments);
    };

    const onDrawForeground = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function (ctx) {
        const ret = onDrawForeground?.apply(this, arguments);
        try { drawBrand(this, ctx); } catch (e) { /* styling must never break a node */ }
        return ret;
    };
}

// ---- Nodes 2.0 (Vue renderer) ----
// There nodes are DOM elements and onDrawForeground never paints, so the same
// look is applied with CSS on nodes we tag with data-aij.
const LOGO_URL = logo.src;
// the pack's folder name and "frontend_only" badges are noise once the logo is there
const HIDDEN_BADGES = new Set(["Aijigyasa_nodes", "aijigyasa-nodes", "frontend_only"]);

function injectVueCSS() {
    if (document.getElementById("aij-brand-css")) return;
    const el = document.createElement("style");
    el.id = "aij-brand-css";
    el.textContent =
        `.lg-node[data-aij] [data-testid="node-state-outline-overlay"]` +
        `{border-color:${BRAND_YELLOW}!important;}` +
        `.aij-logo{width:16px;height:16px;flex:none;margin:0 4px 0 2px;pointer-events:none;}` +
        `.aij-title-btn{width:20px;height:20px;flex:none;display:flex;align-items:center;` +
        `justify-content:center;border:none;border-radius:4px;background:rgba(255,255,255,.08);` +
        `color:#ddd;font:bold 13px sans-serif;cursor:pointer;padding:0;margin-left:3px;}` +
        `.aij-title-btn:hover{background:${BRAND_YELLOW};color:#111!important;}`;
    document.head.appendChild(el);
}

function tagVueNodes() {
    const nodes = app.graph?._nodes;
    if (!nodes) return;
    for (const n of nodes) {
        if (!n.__aijBranded) continue;
        const el = document.querySelector(`.lg-node[data-node-id="${n.id}"]`);
        if (!el) continue;
        if (!el.hasAttribute("data-aij")) el.setAttribute("data-aij", "");

        const row = el.querySelector(`[data-testid="node-header-${n.id}"] > div`);
        if (row && !row.querySelector(".aij-logo")) {
            for (const b of n.aijTitleButtons?.() ?? []) {
                const btn = document.createElement("button");
                btn.className = "aij-title-btn";
                btn.textContent = b.icon;
                btn.title = b.tip ?? "";
                if (b.color) btn.style.color = b.color;
                // stop the node from starting a drag or selection on this click
                btn.addEventListener("pointerdown", (e) => e.stopPropagation());
                btn.addEventListener("click", (e) => { e.stopPropagation(); b.onClick(e); });
                row.appendChild(btn);
            }
            const img = document.createElement("img");
            img.className = "aij-logo";
            img.src = LOGO_URL;
            img.alt = "";
            row.appendChild(img);
        }

        for (const d of el.querySelectorAll("div")) {
            if (d.children.length <= 1 && HIDDEN_BADGES.has(d.textContent.trim())
                && d.style.display !== "none") {
                d.style.display = "none";
            }
        }
    }
}

app.registerExtension({
    name: "aijigyasa.Brand",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        const cat = nodeData?.category;
        if (typeof cat === "string" && cat.startsWith(ROOT_CATEGORY)) brandNodeType(nodeType);
    },
    setup() {
        injectVueCSS();
        // Vue re-renders headers when nodes collapse, move graphs or reload, so re-tag on a light poll
        setInterval(() => { try { tagVueNodes(); } catch (e) { /* never break the UI */ } }, 500);
    },
});
