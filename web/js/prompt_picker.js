import { app } from "../../../scripts/app.js";
import { BRAND_YELLOW } from "./brand.js";

// Prompt Picker: an editable list of label -> prompt. The list is stored as JSON in
// the hidden "entries" widget so it is saved with the workflow and sent to the
// server; the "choice" dropdown is kept in step with the labels.

const ROW_H = 92;    // one option: label line + 3-line prompt + gaps
const MAX_ROWS = 4;  // past this the list scrolls

const INPUT_CSS = "background:#0d0d0d;border:1px solid #333;border-radius:4px;color:#ddd;" +
    "font:11px sans-serif;padding:4px 6px;min-width:0;box-sizing:border-box;";
const BTN_CSS = "border:none;border-radius:4px;cursor:pointer;font:11px sans-serif;padding:4px 8px;flex:none;";

function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
}

function hideWidget(w) {
    // both renderers: the classic canvas reads type/computeSize, Nodes 2.0 reads hidden
    w.type = "hidden";
    w.hidden = true;
    w.options = { ...(w.options || {}), hidden: true };
    w.computeSize = () => [0, -4];
    if (w.element) w.element.style.display = "none";
    for (const k of ["inputEl", "element"]) if (w[k]) w[k].style.display = "none";
}

app.registerExtension({
    name: "aijigyasa.PromptPicker",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AijigyasaPromptPicker") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;
            const choiceW = node.widgets.find((w) => w.name === "choice");
            const entriesW = node.widgets.find((w) => w.name === "entries");
            hideWidget(entriesW);

            let entries = [];
            const read = () => {
                try {
                    const d = JSON.parse(entriesW.value || "[]");
                    entries = Array.isArray(d) ? d.map((e) => ({ label: String(e.label ?? ""), prompt: String(e.prompt ?? "") })) : [];
                } catch { entries = []; }
            };
            const labelsOf = () => entries.map((e, i) => e.label.trim() || `option ${i + 1}`);

            const save = (rebuild = false) => {
                // an empty label would be an option nobody can pick; give it the name the list shows
                entries.forEach((e, i) => { if (!e.label.trim()) e.label = `option ${i + 1}`; });
                entriesW.value = JSON.stringify(entries);
                const labels = labelsOf();
                choiceW.options.values = labels.length ? labels : [""];
                if (!labels.includes(choiceW.value)) choiceW.value = labels[0] ?? "";
                if (rebuild) render(); else mark();
                node.graph?.setDirtyCanvas(true, true);
            };

            // ---- panel ----
            const root = el("div", "display:flex;flex-direction:column;gap:4px;padding:6px;background:#151515;" +
                "border-radius:6px;box-sizing:border-box;overflow:hidden;");
            const list = el("div", "display:flex;flex-direction:column;gap:4px;flex:none;overflow-y:auto;" +
                `max-height:${MAX_ROWS * ROW_H}px;`);
            const addBtn = el("button", BTN_CSS + `background:${BRAND_YELLOW};color:#111;font-weight:600;align-self:flex-start;`,
                "+ add option");
            root.append(list, addBtn);
            root.addEventListener("pointerdown", (e) => e.stopPropagation());
            root.addEventListener("wheel", (e) => {
                const ta = e.target.closest?.("textarea");
                const scroller = ta && ta.scrollHeight > ta.clientHeight ? ta
                    : list.contains(e.target) && list.scrollHeight > list.clientHeight ? list : null;
                if (scroller) { e.stopPropagation(); return; }
                e.preventDefault();
                app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", e));
            }, { passive: false });

            const rowEls = [];
            const mark = () => {
                const labels = labelsOf();
                rowEls.forEach((r, i) => {
                    const on = labels[i] === choiceW.value;
                    r.style.borderColor = on ? BRAND_YELLOW : "#2a2a2a";
                    r.querySelector("[data-pick]").textContent = on ? "●" : "○";
                });
            };

            const render = () => {
                list.innerHTML = "";
                rowEls.length = 0;
                entries.forEach((e, i) => {
                    const row = el("div", `display:flex;flex-direction:column;gap:3px;padding:4px;flex:none;height:${ROW_H - 4}px;` +
                        "box-sizing:border-box;background:#1d1d1d;border:1px solid #2a2a2a;border-radius:5px;");
                    const top = el("div", "display:flex;gap:4px;align-items:center;");
                    const pick = el("div", `color:${BRAND_YELLOW};cursor:pointer;flex:none;font-size:13px;width:14px;`, "○");
                    pick.dataset.pick = "1";
                    pick.title = "Use this option";
                    const label = el("input", INPUT_CSS + "flex:1;font-weight:600;");
                    label.value = e.label;
                    label.placeholder = `option ${i + 1}`;
                    const up = el("div", "color:#888;cursor:pointer;flex:none;padding:0 2px;", "▲");
                    up.title = "Move up";
                    const del = el("div", "color:#ff7b72;cursor:pointer;flex:none;padding:0 3px;", "✕");
                    del.title = "Delete this option";
                    top.append(pick, label, up, del);
                    const text = el("textarea", INPUT_CSS + "flex:1;resize:none;font:11px monospace;line-height:14px;");
                    text.value = e.prompt;
                    text.placeholder = "prompt text for this option";
                    row.append(top, text);

                    pick.addEventListener("click", () => { choiceW.value = labelsOf()[i]; mark(); node.graph?.setDirtyCanvas(true, true); });
                    label.addEventListener("input", () => {
                        const wasChosen = labelsOf()[i] === choiceW.value;
                        e.label = label.value;
                        // renaming the chosen option keeps it chosen instead of jumping to option 1
                        if (wasChosen) choiceW.value = label.value.trim() || `option ${i + 1}`;
                        save();
                    });
                    label.addEventListener("blur", () => { if (!label.value.trim()) { save(true); } });
                    text.addEventListener("input", () => { e.prompt = text.value; save(); });
                    up.addEventListener("click", () => {
                        if (i === 0) return;
                        [entries[i - 1], entries[i]] = [entries[i], entries[i - 1]];
                        save(true);
                    });
                    del.addEventListener("click", () => {
                        if (e.prompt.trim() && !confirm(`Delete option "${labelsOf()[i]}" and its prompt?`)) return;
                        entries.splice(i, 1);
                        save(true);
                    });
                    for (const inp of [label, text]) inp.addEventListener("keydown", (ev) => ev.stopPropagation());

                    list.appendChild(row);
                    rowEls.push(row);
                });
                mark();
                resize();
            };

            addBtn.addEventListener("click", () => {
                entries.push({ label: `option ${entries.length + 1}`, prompt: "" });
                save(true);
                list.scrollTop = list.scrollHeight;
                rowEls.at(-1)?.querySelector("textarea")?.focus();
            });

            const cb = choiceW.callback;
            choiceW.callback = function () { const r = cb?.apply(this, arguments); mark(); return r; };

            const dw = node.addDOMWidget("prompt_picker", "options", root, { serialize: false, hideOnZoom: false });
            dw.computeSize = (w) => [w, 44 + Math.min(Math.max(entries.length, 1), MAX_ROWS) * ROW_H];
            const resize = () => {
                const h = node.computeSize()[1];
                if (Number.isFinite(h)) node.setSize([Math.max(node.size[0], 340), h]);
                node.graph?.setDirtyCanvas(true, true);
            };

            node._ppLoad = () => {
                read();
                if (!entries.length) entries = [{ label: "option 1", prompt: "" }];
                const keep = choiceW.value;
                save(true);
                // a saved workflow's choice survives loading as long as that option still exists
                if (labelsOf().includes(keep)) { choiceW.value = keep; mark(); }
            };
            node._ppLoad();
            node.setSize([360, node.computeSize()[1]]);
        };

        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const r = onConfigure?.apply(this, arguments);
            const ew = this.widgets?.find((w) => w.name === "entries");
            if (ew) hideWidget(ew);
            this._ppLoad?.();
            return r;
        };
    },
});
