import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { BRAND_YELLOW } from "./brand.js";

// API Key Vault panel. The browser only ever sends values TO the server; the
// list it gets back holds names, env var names and a mask, never a key.

const NO_KEYS = "(no keys saved)";
const DEFAULT_MODEL = "(provider default)";
const PROVIDERS = ["openai", "anthropic", "gemini", "openrouter", "other"];
const ROW_H = 28;      // row height + gap
const MAX_ROWS = 6;    // past this the list scrolls
const ENV_SUGGEST = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY",
    "OPENROUTER_API_KEY", "HF_TOKEN", "REPLICATE_API_TOKEN", "FAL_KEY", "ELEVENLABS_API_KEY"];

const INPUT_CSS = "background:#0d0d0d;border:1px solid #333;border-radius:4px;color:#ddd;" +
    "font:11px monospace;padding:4px 6px;min-width:0;";
const BTN_CSS = "border:none;border-radius:4px;cursor:pointer;font:11px sans-serif;padding:4px 8px;flex:none;";

async function call(path, body) {
    const res = body
        ? await api.fetchApi(path, { method: "POST", body: JSON.stringify(body) })
        : await api.fetchApi(path);
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
}

app.registerExtension({
    name: "aijigyasa.ApiKeys",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "AijigyasaApiKey") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            onNodeCreated?.apply(this, arguments);
            const node = this;
            const keyW = node.widgets?.find((w) => w.name === "key");
            const modelW = node.widgets?.find((w) => w.name === "model");
            let keysData = [];

            // the model list belongs to the chosen key; a model from another provider would only fail at the API
            const syncModels = () => {
                if (!modelW) return;
                const k = keysData.find((x) => x.name === keyW?.value);
                const models = k?.models ?? [];
                modelW.options.values = [DEFAULT_MODEL, ...models];
                if (modelW.value !== DEFAULT_MODEL && !models.includes(modelW.value) && models.length) {
                    modelW.value = DEFAULT_MODEL;
                }
                node.graph?.setDirtyCanvas(true, true);
            };
            if (keyW) {
                const cb = keyW.callback;
                keyW.callback = function () {
                    const r = cb?.apply(this, arguments);
                    syncModels();
                    refreshRows?.();
                    return r;
                };
            }
            let refreshRows = null;

            const root = el("div", "display:flex;flex-direction:column;gap:4px;padding:6px;background:#151515;" +
                "border-radius:6px;font:11px monospace;color:#bbb;box-sizing:border-box;overflow:hidden;");
            // the list takes its height from its rows (up to MAX_ROWS, then scrolls), so the
            // add/move bar sits below the last key; a fixed-height box squeezed the rows into each other
            const list = el("div", "display:flex;flex-direction:column;gap:3px;flex:none;overflow-y:auto;" +
                `max-height:${MAX_ROWS * ROW_H}px;`);
            const msg = el("div", "display:none;color:#ff7b72;white-space:normal;");

            // ---- add / edit form ----
            const form = el("div", "display:none;flex-direction:column;gap:4px;padding:6px;border:1px solid #333;border-radius:5px;");
            const fName = el("input", INPUT_CSS); fName.placeholder = "name, e.g. openai";
            const fValue = el("input", INPUT_CSS); fValue.type = "password"; fValue.autocomplete = "new-password";
            const fEnv = el("input", INPUT_CSS); fEnv.placeholder = "env variable (optional), e.g. OPENAI_API_KEY";
            const fProv = el("select", INPUT_CSS);
            PROVIDERS.forEach((p) => { const o = el("option", "", p); o.value = p; fProv.appendChild(o); });
            fProv.title = "Which API this key is for; decides where the model list comes from";
            const fModels = el("input", INPUT_CSS + "display:none;");
            fModels.placeholder = "model names, comma separated";
            fProv.addEventListener("change", () => {
                fModels.style.display = fProv.value === "other" ? "block" : "none";
                resize();
            });
            const guess = (t) => {
                t = t.toLowerCase();
                for (const [n, p] of [["openrouter", "openrouter"], ["open router", "openrouter"], ["anthropic", "anthropic"],
                    ["claude", "anthropic"], ["gemini", "gemini"], ["google", "gemini"], ["openai", "openai"], ["gpt", "openai"]]) {
                    if (t.includes(n)) return p;
                }
                return null;
            };
            for (const i of [fName, fEnv]) {
                i.addEventListener("input", () => {
                    const g = guess(`${fName.value} ${fEnv.value}`);
                    if (g && !editing) { fProv.value = g; fProv.dispatchEvent(new Event("change")); }
                });
            }
            const dl = el("datalist"); dl.id = `aij-env-${Math.random().toString(36).slice(2)}`;
            ENV_SUGGEST.forEach((v) => { const o = el("option"); o.value = v; dl.appendChild(o); });
            fEnv.setAttribute("list", dl.id);
            const fRow = el("div", "display:flex;gap:4px;justify-content:flex-end;");
            const fCancel = el("button", BTN_CSS + "background:#2a2a2a;color:#ccc;", "cancel");
            const fSave = el("button", BTN_CSS + `background:${BRAND_YELLOW};color:#111;font-weight:600;`, "save");
            fRow.append(fCancel, fSave);
            form.append(fName, fValue, fEnv, dl, fProv, fModels, fRow);
            let editing = null;

            const openForm = (row) => {
                editing = row?.name ?? null;
                fName.value = row?.name ?? "";
                fName.disabled = !!row;
                fValue.value = "";
                fValue.placeholder = row ? "new value (leave empty to keep the current one)" : "paste the API key";
                fEnv.value = row?.env ?? "";
                fProv.value = row?.provider ?? "openai";
                fModels.value = row?.models_source === "typed" ? (row.models || []).join(", ") : "";
                fModels.style.display = fProv.value === "other" ? "block" : "none";
                form.style.display = "flex";
                (row ? fValue : fName).focus();
                resize();
            };
            const closeForm = () => {
                form.style.display = "none";
                fValue.value = ""; // do not leave a pasted key sitting in the page
                resize();
            };
            fCancel.addEventListener("click", closeForm);
            fSave.addEventListener("click", async () => {
                try {
                    const body = { name: editing ?? fName.value, env: fEnv.value, provider: fProv.value };
                    if (fValue.value.trim() || !editing) body.value = fValue.value;
                    if (fProv.value === "other") body.models = fModels.value;
                    let data = await call("/aijigyasa/keys/set", body);
                    const name = body.name.trim().replace(/\s+/g, " ");
                    if (!editing && keyW) keyW.value = name;
                    closeForm();
                    render(data);
                    // a new key fetches its model list straight away
                    const k = data.keys.find((x) => x.name === name);
                    if (k && k.provider !== "other" && !k.models.length) fetchModels(name);
                } catch (e) { showMsg(e.message); }
            });
            for (const i of [fName, fValue, fEnv, fModels]) {
                i.addEventListener("keydown", (e) => {
                    e.stopPropagation(); // typing must not trigger canvas shortcuts
                    if (e.key === "Enter") fSave.click();
                    if (e.key === "Escape") closeForm();
                });
            }

            // ---- footer: add + storage folder ----
            const foot = el("div", "display:flex;gap:4px;align-items:center;flex:none;");
            const addBtn = el("button", BTN_CSS + `background:${BRAND_YELLOW};color:#111;font-weight:600;`, "+ add key");
            const where = el("div", "flex:1;min-width:0;color:#666;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left;");
            const moveBtn = el("button", BTN_CSS + "background:#2a2a2a;color:#ccc;", "📁 move");
            moveBtn.title = "Store the keys in a different folder";
            foot.append(addBtn, where, moveBtn);
            addBtn.addEventListener("click", () => openForm(null));
            moveBtn.addEventListener("click", async () => {
                const d = prompt("Folder to keep the API keys in (the keys file is moved there):", where.title || "");
                if (!d) return;
                try { render(await call("/aijigyasa/keys/move", { folder: d })); } catch (e) { showMsg(e.message); }
            });

            root.append(list, form, msg, foot);
            root.addEventListener("pointerdown", (e) => e.stopPropagation());
            root.addEventListener("wheel", (e) => {
                const canScroll = list.contains(e.target) && list.scrollHeight > list.clientHeight;
                if (canScroll) { e.stopPropagation(); return; }
                e.preventDefault();
                app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", e));
            }, { passive: false });

            const showMsg = (t, ok = false) => {
                msg.textContent = t ? `${ok ? "✓" : "⚠"} ${t}` : "";
                msg.style.color = ok ? "#6fd36f" : "#ff7b72";
                msg.style.display = t ? "block" : "none";
                resize();
            };

            const fetchModels = async (name) => {
                showMsg(`fetching models for ${name}…`, true);
                try {
                    const d = await call("/aijigyasa/keys/models", { name });
                    render(d);
                    showMsg(`${name}: ${d.fetched} models`, true);
                } catch (e) { showMsg(`${name}: ${e.message}`); }
            };

            let rowsN = 0;
            const render = (data) => {
                showMsg("");
                list.innerHTML = "";
                const keys = data.keys || [];
                keysData = keys;
                refreshRows = () => render(data);
                rowsN = keys.length;
                where.textContent = data.folder;
                where.title = data.folder;
                if (!keys.length) list.appendChild(el("div", `color:#777;padding:0 4px;flex:none;line-height:${ROW_H - 3}px;`, "no keys yet: + add key"));
                for (const k of keys) {
                    const row = el("div", `display:flex;align-items:center;gap:6px;padding:0 5px;height:${ROW_H - 3}px;flex:none;` +
                        "box-sizing:border-box;background:#1d1d1d;" +
                        `border-radius:4px;border:1px solid ${keyW?.value === k.name ? BRAND_YELLOW : "#2a2a2a"};cursor:pointer;`);
                    row.title = "Use this key";
                    const name = el("div", "color:#fff;flex:none;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;", k.name);
                    const mask = el("div", "flex:1;min-width:0;color:#777;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
                        "••••••••" + (k.hint ? k.hint : "") + (k.env ? `  → $${k.env}` : ""));
                    mask.title = (k.encrypted ? "encrypted for this Windows user" : "stored unencrypted") +
                        (k.env ? `\nalso set as environment variable ${k.env}` : "") + `\nupdated ${k.updated}`;
                    const prov = el("div", "flex:none;color:#999;font-size:10px;padding:0 4px;border:1px solid #333;border-radius:3px;",
                        `${k.provider}${k.models.length ? ` · ${k.models.length}` : ""}`);
                    prov.title = k.models.length
                        ? `${k.models.length} models (${k.models_source === "typed" ? "typed by you" : `fetched ${k.models_updated}`})`
                        : "no model list yet";
                    const sync = el("div", "color:#ccc;cursor:pointer;padding:0 3px;flex:none;", "⟳");
                    sync.title = k.provider === "other" ? "Provider 'other': type model names with ✎" : "Fetch this key's model list from the provider";
                    sync.addEventListener("click", (e) => { e.stopPropagation(); fetchModels(k.name); });
                    const edit = el("div", "color:#ccc;cursor:pointer;padding:0 3px;flex:none;", "✎");
                    edit.title = "Change value, env variable or provider";
                    const del = el("div", "color:#ff7b72;cursor:pointer;padding:0 3px;flex:none;", "✕");
                    del.title = "Delete this key";
                    edit.addEventListener("click", (e) => { e.stopPropagation(); openForm(k); });
                    del.addEventListener("click", async (e) => {
                        e.stopPropagation();
                        if (!confirm(`Delete the key "${k.name}"? Workflows using it will stop until you add it again.`)) return;
                        try { render(await call("/aijigyasa/keys/delete", { name: k.name })); } catch (er) { showMsg(er.message); }
                    });
                    row.addEventListener("click", () => {
                        if (keyW) keyW.value = k.name;
                        render(data);
                        syncModels();
                        node.graph?.setDirtyCanvas(true, true);
                    });
                    row.append(name, mask, prov, sync, edit, del);
                    list.appendChild(row);
                }
                // the combo lists only names; that name is all the workflow will save
                if (keyW) {
                    keyW.options.values = keys.length ? keys.map((k) => k.name) : [NO_KEYS];
                    if (keyW.value === NO_KEYS && keys.length) keyW.value = keys[0].name;
                }
                syncModels();
                resize();
            };

            const refresh = async () => {
                try { render(await call("/aijigyasa/keys/list")); } catch (e) { showMsg(e.message); }
            };

            const dw = node.addDOMWidget("key_vault", "keys", root, { serialize: false, hideOnZoom: false });
            dw.computeSize = (w) => [w, 50 + Math.min(Math.max(rowsN, 1), MAX_ROWS) * ROW_H +
                (form.style.display === "none" ? 0 : 150 + (fModels.style.display === "none" ? 0 : 28)) + (msg.style.display === "none" ? 0 : 30)];
            const resize = () => {
                const h = node.computeSize()[1];
                if (Number.isFinite(h)) node.setSize([Math.max(node.size[0], 320), h]);
                node.graph?.setDirtyCanvas(true, true);
            };
            node.setSize([340, node.computeSize()[1]]);
            refresh();
        };
    },
});
