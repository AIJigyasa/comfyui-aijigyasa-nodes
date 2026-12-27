import { app } from "../../../scripts/app.js";
import { ROOT_CATEGORY, BRAND_YELLOW, brandNodeType } from "./brand.js";

// Group Switch: one toggle drives every group sharing a title, wherever those
// groups sit on the canvas. Frontend-only (isVirtualNode) so it is never sent
// to the server and cannot fail validation.

const TYPE = "AijigyasaGroupSwitch";
const MODE_ALWAYS = 0;
const MODE_NEVER = 2;   // mute
const MODE_BYPASS = 4;

const ROW_H = 30;
const BTN_CSS = "height:22px;border:none;border-radius:5px;background:rgba(255,255,255,0.08);" +
    "color:#ddd;font:12px sans-serif;cursor:pointer;padding:0;flex:none;";

const norm = (s) => String(s ?? "").trim().toLowerCase();

function currentGraph() {
    return app.canvas?.graph ?? app.graph;
}

function allGroups(graph) {
    return graph?._groups ?? graph?.groups ?? [];
}

function groupTitles(graph) {
    const seen = new Map();
    for (const g of allGroups(graph)) {
        const t = String(g.title ?? "").trim();
        if (t && !seen.has(norm(t))) seen.set(norm(t), t);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

function rectOf(g) {
    const [x, y] = g.pos ?? g._pos ?? [0, 0];
    const [w, h] = g.size ?? g._size ?? [0, 0];
    return [x, y, w, h];
}

// A node belongs to a group when its centre lies inside the group — the same
// rule ComfyUI uses when you drag a group and its nodes move with it.
function nodesInGroups(graph, name, exclude) {
    const groups = allGroups(graph).filter((g) => norm(g.title) === norm(name));
    const nodes = new Set();
    for (const g of groups) {
        const [gx, gy, gw, gh] = rectOf(g);
        for (const n of graph._nodes ?? graph.nodes ?? []) {
            if (n === exclude) continue;
            const cx = n.pos[0] + n.size[0] / 2;
            const cy = n.pos[1] + n.size[1] / 2;
            if (cx >= gx && cx <= gx + gw && cy >= gy && cy <= gy + gh) nodes.add(n);
        }
    }
    return { groups, nodes: [...nodes] };
}

class GroupSwitchNode extends LiteGraph.LGraphNode {
    constructor(title) {
        // the type id leaked into the title bar ("AijigyasaGroupSwitch") when no title was passed
        super(title && title !== TYPE ? title : "Group Switch");
        this.isVirtualNode = true;
        this.serialize_widgets = false;
        this.properties = this.properties || {};
        this.properties.rows ??= [];          // [{ name, active }]
        this.properties.off_mode ??= "bypass";
        this.properties.behavior ??= "independent";
        this.rebuild();
    }

    offModeValue() {
        return this.properties.off_mode === "mute" ? MODE_NEVER : MODE_BYPASS;
    }

    applyRow(row) {
        const graph = currentGraph();
        const { groups, nodes } = nodesInGroups(graph, row.name, this);
        const mode = row.active ? MODE_ALWAYS : this.offModeValue();
        for (const n of nodes) n.mode = mode;
        row._groups = groups.length;
        row._nodes = nodes.length;
    }

    applyAll() {
        for (const row of this.properties.rows) this.applyRow(row);
        this.refreshLabels();
        currentGraph()?.setDirtyCanvas(true, true);
    }

    setRowActive(index, active) {
        const rows = this.properties.rows;
        if (!rows[index]) return;
        if (this.properties.behavior === "one at a time" && active) {
            rows.forEach((r, i) => (r.active = i === index));
        } else {
            rows[index].active = active;
        }
        this.applyAll();
    }

    rowLabel(row) {
        this.applyCountsOnly(row);
        // a name that matches nothing must say so, not look like it worked
        if (!row._groups) return `${row.name}  ⚠ no group found`;
        return `${row.name}  (${row._groups} grp · ${row._nodes} nodes)`;
    }

    applyCountsOnly(row) {
        const { groups, nodes } = nodesInGroups(currentGraph(), row.name, this);
        row._groups = groups.length;
        row._nodes = nodes.length;
    }

    refreshLabels() {
        this.renderRows?.();
    }

    // Body: the bypass/mute choice on top, then one row per group. Rows are a
    // single DOM widget (built once) so each can carry toggle, jump and remove
    // buttons and render the same in classic and Nodes 2.0.
    rebuild() {
        if (!this.__offWidget) {
            this.__offWidget = this.addWidget("combo", "when off", this.properties.off_mode,
                (v) => this.setOffMode(v), { values: ["bypass", "mute"] });
        }
        this.__offWidget.value = this.properties.off_mode;
        if (!this.__rowsEl) this.buildRowsWidget();
        this.renderRows();
        const sz = this.computeSize();
        this.size = [Math.max(this.size?.[0] ?? 0, 300), sz[1]];
        currentGraph()?.setDirtyCanvas(true, true);
    }

    buildRowsWidget() {
        const el = document.createElement("div");
        el.style.cssText = "display:flex;flex-direction:column;gap:4px;width:100%;padding:2px 0;";
        // scrolling over the rows must still zoom the graph, like any node
        el.addEventListener("wheel", (e) => {
            e.preventDefault(); e.stopPropagation();
            app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", {
                clientX: e.clientX, clientY: e.clientY, deltaX: e.deltaX, deltaY: e.deltaY,
                deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
                bubbles: true, cancelable: true }));
        }, { passive: false });
        el.addEventListener("pointerdown", (e) => e.stopPropagation());
        this.__rowsEl = el;
        const w = this.addDOMWidget("group_rows", "rows", el, { serialize: false, hideOnZoom: false });
        w.computeSize = (width) => [width, Math.max(1, this.properties.rows.length) * ROW_H + 8];
    }

    renderRows() {
        const el = this.__rowsEl;
        if (!el) return;
        const rows = this.properties.rows;
        const offWord = this.properties.off_mode === "mute" ? "muted" : "bypassed";
        // skip rebuilding the DOM when nothing visible changed, so clicks are never eaten
        const key = JSON.stringify([offWord, rows.map((r) => {
            this.applyCountsOnly(r);
            return [r.name, !!r.active, r._groups, r._nodes];
        })]);
        if (key === this.__rowsKey) return;
        this.__rowsKey = key;
        el.innerHTML = "";

        if (!rows.length) {
            const b = document.createElement("button");
            b.textContent = "click + to add a group";
            b.style.cssText = BTN_CSS + "width:100%;height:26px;";
            b.addEventListener("click", (e) => this.pickGroup(e));
            el.appendChild(b);
            return;
        }

        rows.forEach((row, i) => {
            const r = document.createElement("div");
            r.style.cssText = `display:flex;align-items:center;gap:4px;height:${ROW_H - 4}px;` +
                "padding:0 4px 0 8px;border-radius:6px;background:rgba(255,255,255,0.04);";

            const label = document.createElement("div");
            label.style.cssText = "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;" +
                "white-space:nowrap;font:12px sans-serif;color:#ccc;";
            // a name that matches nothing must say so, not look like it worked
            label.textContent = row._groups
                ? `${row.name}  (${row._groups} grp · ${row._nodes} nodes)`
                : `${row.name}  ⚠ no group found`;
            label.title = label.textContent;
            if (!row._groups) label.style.color = "#ff9b8a";

            const toggle = document.createElement("button");
            toggle.textContent = row.active ? "active" : offWord;
            toggle.title = "Toggle this group";
            toggle.style.cssText = BTN_CSS + "width:68px;" + (row.active
                ? `background:${BRAND_YELLOW};color:#111;font-weight:600;`
                : "background:#1a1a1a;color:#999;");
            toggle.addEventListener("click", () => this.setRowActive(i, !row.active));

            const jump = document.createElement("button");
            jump.textContent = "⌖";
            jump.title = "Jump to this group (click again for the next one with the same name)";
            jump.style.cssText = BTN_CSS + "width:24px;font-size:14px;";
            jump.disabled = !row._groups;
            jump.addEventListener("click", () => this.jumpTo(row));

            const del = document.createElement("button");
            del.textContent = "✕";
            del.title = "Remove from this switch (the group itself is not deleted)";
            del.style.cssText = BTN_CSS + "width:24px;color:#ff7b72;";
            del.addEventListener("click", () => this.removeRow(i));

            r.append(label, toggle, jump, del);
            el.appendChild(r);
        });
    }

    removeRow(i) {
        const row = this.properties.rows[i];
        if (!row) return;
        // a removed row would otherwise leave its groups stuck bypassed or muted
        if (!row.active) {
            for (const n of nodesInGroups(currentGraph(), row.name, this).nodes) n.mode = MODE_ALWAYS;
        }
        this.properties.rows.splice(i, 1);
        this.rebuild();
    }

    jumpTo(row) {
        const graph = currentGraph();
        const groups = allGroups(graph).filter((g) => norm(g.title) === norm(row.name));
        if (!groups.length) return;
        row._jump = ((row._jump ?? -1) + 1) % groups.length;
        const [gx, gy, gw, gh] = rectOf(groups[row._jump]);
        const canvas = app.canvas;
        // writing ds.offset directly moves nothing on screen in the new frontend
        // (Nodes 2.0 never hears about it), so use its own animated camera
        if (typeof canvas.animateToBounds === "function") {
            canvas.animateToBounds([gx, gy, gw, gh]);
            return;
        }
        const ds = canvas.ds;
        const el = canvas.canvas;
        const vw = el.clientWidth || el.width, vh = el.clientHeight || el.height;
        // zoom so the whole group fits with some margin, but never zoom in past 1x
        ds.scale = Math.min(1, (vw * 0.8) / gw, (vh * 0.8) / gh);
        ds.offset[0] = vw / (2 * ds.scale) - (gx + gw / 2);
        ds.offset[1] = vh / (2 * ds.scale) - (gy + gh / 2);
        canvas.setDirty(true, true);
    }

    aijTitleButtons() {
        return [
            { icon: "+", tip: "Add group", color: BRAND_YELLOW, onClick: (e) => this.pickGroup(e) },
            { icon: "⚙", tip: "Settings", onClick: (e) => this.openSettings(e) },
        ];
    }

    setOffMode(v) {
        this.properties.off_mode = v;
        this.rebuild();   // toggle "off" label reads muted/bypassed
        this.applyAll();
    }

    setBehavior(v) {
        this.properties.behavior = v;
        if (v === "one at a time") {
            const first = this.properties.rows.findIndex((r) => r.active);
            this.properties.rows.forEach((r, i) => (r.active = i === Math.max(0, first)));
        }
        this.applyAll();
    }

    setAll(on) {
        this.properties.rows.forEach((r, i) => (r.active = on &&
            (this.properties.behavior === "one at a time" ? i === 0 : true)));
        this.applyAll();
    }

    openSettings(e) {
        const p = this.properties;
        const tick = (cond, text) => `${cond ? "✓" : "  "} ${text}`;
        const items = [
            { content: "Behavior", disabled: true },
            { content: tick(p.behavior === "independent", "Independent"), callback: () => this.setBehavior("independent") },
            { content: tick(p.behavior === "one at a time", "One at a time"), callback: () => this.setBehavior("one at a time") },
            null,
            { content: "All on", callback: () => this.setAll(true) },
            { content: "All off", callback: () => this.setAll(false) },
            { content: "Re-apply switches", callback: () => this.applyAll() },
        ];
        new LiteGraph.ContextMenu(items, { event: e ?? window.event, title: "Group Switch" });
    }

    addRow(name) {
        name = String(name ?? "").trim();
        if (!name) return;
        if (this.properties.rows.some((r) => norm(r.name) === norm(name))) return;
        // a new row reflects the group's current state rather than forcing it on
        const { nodes } = nodesInGroups(currentGraph(), name, this);
        const active = !nodes.length || nodes.some((n) => n.mode === MODE_ALWAYS);
        this.properties.rows.push({ name, active });
        this.rebuild();
    }

    pickGroup(e) {
        const used = new Set(this.properties.rows.map((r) => norm(r.name)));
        const titles = groupTitles(currentGraph()).filter((t) => !used.has(norm(t)));
        const items = titles.map((t) => ({ content: t, callback: () => this.addRow(t) }));
        items.push(null, {
            content: "type a name…",
            callback: () => {
                const v = prompt("Group name (every group with this title is switched together):");
                if (v) this.addRow(v);
            },
        });
        new LiteGraph.ContextMenu(items, { event: e ?? window.event, title: "Add group" });
    }

    getExtraMenuOptions(_canvas, options) {
        options.push({ content: "Re-apply switches", callback: () => this.applyAll() });
    }

    onConfigure() {
        if (this.title === TYPE) this.title = "Group Switch";
        this.properties.rows ??= [];
        this.rebuild();
    }

    computeSize() {
        const s = super.computeSize();
        return [Math.max(s[0], 300), s[1]];
    }
}

app.registerExtension({
    name: "aijigyasa.GroupSwitch",
    registerCustomNodes() {
        GroupSwitchNode.title = "Group Switch";
        brandNodeType(GroupSwitchNode);
        LiteGraph.registerNodeType(TYPE, GroupSwitchNode);
        // registerNodeType derives category from the type name ("" here), so set it after
        GroupSwitchNode.category = `${ROOT_CATEGORY}/🔀 Logic & Flow`;
    },
    setup() {
        // labels show live counts, so refresh them as groups are added/renamed
        setInterval(() => {
            for (const n of currentGraph()?._nodes ?? []) {
                if (n.type === TYPE) n.refreshLabels?.();
            }
        }, 1500);
    },
});
