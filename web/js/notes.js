import { app } from "../../../scripts/app.js";
import { ROOT_CATEGORY, BRAND_YELLOW, brandNodeType } from "./brand.js";
import { renderMarkdown, toggleTask } from "./markdown.js";

// Notes: a notebook that lives on the canvas. Frontend-only (isVirtualNode), and
// kept in node.properties so it is saved inside the workflow.

const TYPE = "AijigyasaNotes";
const COLORS = ["#F5C518", "#3fb950", "#58a6ff", "#ff7b72", "#bc8cff", "#8b949e"];

const BTN_CSS = "border:none;border-radius:4px;cursor:pointer;font:11px sans-serif;padding:3px 7px;" +
    "background:#333;color:#ddd;flex:none;";

function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
}

function injectCSS() {
    if (document.getElementById("aij-notes-css")) return;
    const s = el("style");
    s.id = "aij-notes-css";
    s.textContent = `
.aij-md{overflow:auto;background:#0d0d0d;border-radius:4px;padding:8px 10px;color:#ddd;line-height:1.45;
  font-family:sans-serif;word-wrap:break-word;user-select:text;cursor:text;}
.aij-md h1{font-size:1.6em;margin:4px 0;} .aij-md h2{font-size:1.3em;margin:4px 0;} .aij-md h3{font-size:1.1em;margin:3px 0;}
.aij-md pre{background:#1c1c1c;padding:6px 8px;border-radius:4px;overflow:auto;font-family:monospace;margin:4px 0;}
.aij-md code{background:#262626;padding:0 3px;border-radius:3px;font-family:monospace;}
.aij-md a{color:#58a6ff;} .aij-md hr{border:none;border-top:1px solid #333;}
.aij-md blockquote{border-left:3px solid #444;margin:2px 0;padding-left:8px;color:#aaa;}
.aij-md .gap{height:.7em;}
.aij-md .task{display:flex;gap:6px;align-items:flex-start;cursor:pointer;}
.aij-md .task.on span{text-decoration:line-through;color:#777;}`;
    document.head.appendChild(s);
}

const newPage = (n) => ({ title: `page ${n}`, text: "", color: COLORS[0] });

class NotesNode extends LiteGraph.LGraphNode {
    constructor(title) {
        super(title && title !== TYPE ? title : "Notes");
        this.isVirtualNode = true;
        this.serialize_widgets = false;
        this.properties = this.properties || {};
        this.properties.pages ??= [newPage(1)];
        this.properties.page ??= 0;
        this.properties.preview ??= false;
        this.properties.locked ??= false;
        this.properties.font ??= 12;
        injectCSS();
        this.build();
        this.size = [420, 360];
        this.refresh();
    }

    // properties can arrive from someone else's workflow, so repair rather than trust them
    repair() {
        const p = this.properties;
        const pages = Array.isArray(p.pages) ? p.pages : [];
        p.pages = pages.map((x, i) => ({
            title: String(x?.title ?? `page ${i + 1}`),
            text: String(x?.text ?? ""),
            color: COLORS.includes(x?.color) ? x.color : COLORS[0],
        }));
        if (!p.pages.length) p.pages = [newPage(1)];
        p.page = Math.min(Math.max(Number(p.page) || 0, 0), p.pages.length - 1);
        p.font = Math.min(Math.max(Number(p.font) || 12, 9), 24);
    }

    get current() { return this.properties.pages[this.properties.page]; }

    changed() {
        this.graph?.setDirtyCanvas(true, true);
    }

    build() {
        const root = el("div", "display:flex;flex-direction:column;gap:4px;padding:6px;background:#151515;" +
            "border-radius:6px;box-sizing:border-box;height:100%;overflow:hidden;");
        this.$tabs = el("div", "display:flex;gap:3px;overflow-x:auto;flex:none;scrollbar-width:thin;");

        const bar = el("div", "display:flex;gap:3px;flex-wrap:wrap;align-items:center;flex:none;");
        const button = (label, tip, onClick) => {
            const b = el("button", BTN_CSS, label);
            b.title = tip;
            b.addEventListener("click", onClick);
            bar.appendChild(b);
            return b;
        };
        this.$view = button("👁 preview", "Switch between writing and formatted view", () => {
            this.properties.preview = !this.properties.preview;
            this.refresh();
        });
        this.$lock = button("🔓", "Lock against accidental edits", () => {
            this.properties.locked = !this.properties.locked;
            this.refresh();
        });
        button("☑", "Add a checklist item", () => this.insert("- [ ] ", true));
        button("🕒", "Insert date and time", () => this.insert(`${new Date().toLocaleString()} `));
        button("A−", "Smaller text", () => { this.properties.font -= 1; this.refresh(); });
        button("A+", "Bigger text", () => { this.properties.font += 1; this.refresh(); });
        for (const c of COLORS) {
            const dot = el("div", `width:11px;height:11px;border-radius:50%;cursor:pointer;background:${c};flex:none;`);
            dot.title = "Page colour";
            dot.addEventListener("click", () => { this.current.color = c; this.refresh(); });
            bar.appendChild(dot);
        }
        button("copy", "Copy this page", (e) => this.copy(e.currentTarget));
        button("export", "Save all pages as a .md file", () => this.exportFile());
        button("import", "Add pages from a .md or .txt file", () => this.importFile());

        this.$search = el("input", "background:#0d0d0d;border:1px solid #333;border-radius:4px;color:#ddd;" +
            "font:11px sans-serif;padding:3px 6px;flex:none;");
        this.$search.placeholder = "search all pages";
        this.$search.addEventListener("input", () => this.search());
        this.$hits = el("div", "display:none;flex-direction:column;gap:2px;max-height:90px;overflow:auto;flex:none;");

        this.$edit = el("textarea", "flex:1;min-height:0;resize:none;background:#0d0d0d;border:1px solid #333;" +
            "border-radius:4px;color:#ddd;font-family:monospace;padding:8px 10px;box-sizing:border-box;");
        this.$edit.placeholder = "# heading\n**bold**  *italic*  `code`\n- list\n- [ ] checklist\nlinks: https://…";
        this.$edit.addEventListener("input", () => { this.current.text = this.$edit.value; this.count(); this.changed(); });
        this.$md = el("div", "flex:1;min-height:0;");
        this.$md.className = "aij-md";
        this.$md.addEventListener("change", (e) => {
            const line = e.target.dataset?.line;
            if (line == null) return;
            if (this.properties.locked) { e.target.checked = !e.target.checked; return; }
            this.current.text = toggleTask(this.current.text, Number(line));
            this.refresh();
        });
        this.$foot = el("div", "color:#777;font:10px sans-serif;flex:none;");

        root.append(this.$tabs, bar, this.$search, this.$hits, this.$edit, this.$md, this.$foot);
        root.addEventListener("pointerdown", (e) => e.stopPropagation());
        // typing must not trigger ComfyUI shortcuts (ctrl+z would undo the graph instead of the text)
        root.addEventListener("keydown", (e) => e.stopPropagation());
        root.addEventListener("wheel", (e) => {
            const box = [this.$edit, this.$md, this.$hits, this.$tabs].find((b) => b.contains(e.target));
            const scrolls = box && !e.ctrlKey && (box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth);
            if (scrolls) { e.stopPropagation(); return; }
            e.preventDefault();
            app.canvas?.canvas?.dispatchEvent(new WheelEvent("wheel", e));
        }, { passive: false });

        this.addDOMWidget("notes", "notes", root, { serialize: false, hideOnZoom: false, getMinHeight: () => 240 });
    }

    refresh() {
        this.repair();
        const p = this.properties, page = this.current;

        this.$tabs.innerHTML = "";
        p.pages.forEach((pg, i) => {
            const on = i === p.page;
            const tab = el("div", "display:flex;gap:5px;align-items:center;padding:3px 8px;border-radius:4px;cursor:pointer;" +
                `font:11px sans-serif;flex:none;border-bottom:2px solid ${pg.color};` +
                `background:${on ? "#333" : "#1d1d1d"};color:${on ? "#fff" : "#999"};`);
            tab.appendChild(el("span", "", pg.title));
            tab.title = "Double-click to rename";
            tab.addEventListener("click", () => { if (p.page !== i) { p.page = i; this.refresh(); } });
            tab.addEventListener("dblclick", () => {
                if (p.locked) return;
                const name = prompt("Page name", pg.title);
                if (name?.trim()) { pg.title = name.trim(); this.refresh(); }
            });
            if (on && !p.locked && p.pages.length > 1) {
                const x = el("span", "color:#ff7b72;", "✕");
                x.title = "Delete this page";
                x.addEventListener("click", (e) => {
                    e.stopPropagation();
                    if (pg.text.trim() && !confirm(`Delete "${pg.title}" and its text?`)) return;
                    p.pages.splice(i, 1);
                    this.refresh();
                });
                tab.appendChild(x);
            }
            this.$tabs.appendChild(tab);
        });
        if (!p.locked) {
            const add = el("button", BTN_CSS + `background:${BRAND_YELLOW};color:#111;font-weight:600;`, "+");
            add.title = "New page";
            add.addEventListener("click", () => {
                p.pages.push({ ...newPage(p.pages.length + 1), color: page.color });
                p.page = p.pages.length - 1;
                p.preview = false;
                this.refresh();
                this.$edit.focus();
            });
            this.$tabs.appendChild(add);
        }

        this.$view.textContent = p.preview ? "✎ write" : "👁 preview";
        this.$lock.textContent = p.locked ? "🔒" : "🔓";
        this.$edit.style.display = p.preview ? "none" : "block";
        this.$md.style.display = p.preview ? "block" : "none";
        this.$edit.readOnly = p.locked;
        this.$edit.style.fontSize = this.$md.style.fontSize = `${p.font}px`;
        if (this.$edit.value !== page.text) this.$edit.value = page.text;
        this.$md.innerHTML = p.preview ? renderMarkdown(page.text) : "";
        this.count();
        this.changed();
    }

    count() {
        const t = this.current.text;
        const words = t.trim() ? t.trim().split(/\s+/).length : 0;
        const tasks = t.match(/^\s*[-*]\s+\[[ xX]\]/gm) ?? [];
        const done = tasks.filter((x) => /\[[xX]\]/.test(x)).length;
        this.$foot.textContent = `${words} words · ${t.length} characters` +
            (tasks.length ? ` · ${done}/${tasks.length} tasks done` : "") + " · saved with the workflow";
    }

    search() {
        const q = this.$search.value.trim().toLowerCase();
        this.$hits.innerHTML = "";
        this.$hits.style.display = q ? "flex" : "none";
        if (!q) return;
        this.properties.pages.forEach((pg, i) => {
            pg.text.split("\n").forEach((line, n) => {
                const at = line.toLowerCase().indexOf(q);
                if (at < 0 || this.$hits.childElementCount >= 50) return;
                const hit = el("div", "cursor:pointer;font:11px sans-serif;color:#bbb;white-space:nowrap;overflow:hidden;" +
                    "text-overflow:ellipsis;flex:none;", `${pg.title} · line ${n + 1}: ${line.slice(Math.max(0, at - 20), at + 60)}`);
                hit.addEventListener("click", () => {
                    this.properties.page = i;
                    this.properties.preview = false;
                    this.refresh();
                    const start = pg.text.split("\n").slice(0, n).join("\n").length + (n ? 1 : 0) + at;
                    this.$edit.focus();
                    this.$edit.setSelectionRange(start, start + q.length);
                    this.$edit.scrollTop = Math.max(0, (n - 3) * this.properties.font * 1.3);
                });
                this.$hits.appendChild(hit);
            });
        });
        if (!this.$hits.childElementCount) this.$hits.appendChild(el("div", "color:#777;font:11px sans-serif;", "nothing found"));
    }

    insert(text, onNewLine = false) {
        if (this.properties.locked) return;
        const page = this.current;
        const writing = !this.properties.preview;
        const at = writing ? this.$edit.selectionStart : page.text.length;
        const before = page.text.slice(0, at);
        const lead = onNewLine && before && !before.endsWith("\n") ? "\n" : "";
        page.text = before + lead + text + page.text.slice(writing ? this.$edit.selectionEnd : at);
        this.refresh();
        if (writing) {
            const pos = at + lead.length + text.length;
            this.$edit.focus();
            this.$edit.setSelectionRange(pos, pos);
        }
    }

    async copy(button) {
        try {
            await navigator.clipboard.writeText(this.current.text);
            button.textContent = "copied";
        } catch {
            button.textContent = "copy blocked";  // browsers refuse the clipboard on non-local http
        }
        setTimeout(() => { button.textContent = "copy"; }, 1200);
    }

    exportFile() {
        const body = this.properties.pages.map((p) => `<!-- page: ${p.title.replace(/--+>/g, "")} -->\n${p.text}`).join("\n\n");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([body], { type: "text/markdown" }));
        a.download = `${(this.title || "notes").replace(/[^\w\- ]+/g, "").trim() || "notes"}.md`;
        a.click();
        URL.revokeObjectURL(a.href);
    }

    importFile() {
        if (this.properties.locked) return;
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".md,.txt,text/plain,text/markdown";
        input.addEventListener("change", async () => {
            const file = input.files?.[0];
            if (!file) return;
            const text = (await file.text()).replace(/\r\n/g, "\n");
            // our own export splits back into its pages; any other file becomes one page
            const parts = text.split(/^<!-- page: (.*?) -->\n/m);
            const pages = [];
            if (parts.length === 1) pages.push({ title: file.name.replace(/\.\w+$/, ""), text });
            else {
                if (parts[0].trim()) pages.push({ title: file.name, text: parts[0].trim() });
                for (let i = 1; i < parts.length; i += 2) {
                    pages.push({ title: parts[i], text: parts[i + 1].replace(/\n\n$/, "") });
                }
            }
            this.properties.page = this.properties.pages.length;
            this.properties.pages.push(...pages);  // added, never overwriting what is there
            this.refresh();
        });
        input.click();
    }

    onConfigure() {
        if (this.title === TYPE) this.title = "Notes";
        this.refresh();
    }

    computeSize() {
        const s = super.computeSize();
        return [Math.max(s[0], 320), s[1]];
    }
}

app.registerExtension({
    name: "aijigyasa.Notes",
    registerCustomNodes() {
        NotesNode.title = "Notes";
        brandNodeType(NotesNode);
        LiteGraph.registerNodeType(TYPE, NotesNode);
        // registerNodeType derives category from the type name, so set it after
        NotesNode.category = `${ROOT_CATEGORY}/💬 Prompt`;
    },
});
