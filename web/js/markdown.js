// A small markdown renderer for the Notes node.
// Notes travel inside workflows, which get shared, so every character is escaped
// before any tag is added and only http(s) links become clickable.

const esc = (s) => s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function inline(line) {
    // code spans and links are lifted out first so their contents are not styled
    const kept = [];
    const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
    let s = line.replace(/\u0000/g, "");
    s = s.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`));
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"')]+)/g, (_, text, url, bare) =>
        keep(`<a href="${esc(url ?? bare)}" target="_blank" rel="noopener noreferrer">${esc(text ?? bare)}</a>`));
    s = esc(s)
        .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
        .replace(/\*([^*\s][^*]*)\*/g, "<i>$1</i>")
        .replace(/~~([^~]+)~~/g, "<s>$1</s>");
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
}

export function renderMarkdown(src) {
    const out = [];
    let code = null;
    String(src ?? "").split("\n").forEach((line, n) => {
        if (/^\s*```/.test(line)) {
            if (code) { out.push(`<pre>${esc(code.join("\n"))}</pre>`); code = null; } else code = [];
            return;
        }
        if (code) { code.push(line); return; }
        let m;
        if ((m = line.match(/^(#{1,3})\s+(.*)$/))) out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
        else if ((m = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/))) {
            const on = m[1] !== " ";
            out.push(`<label class="task${on ? " on" : ""}"><input type="checkbox" data-line="${n}"${on ? " checked" : ""}>` +
                `<span>${inline(m[2])}</span></label>`);
        } else if ((m = line.match(/^(\s*)[-*]\s+(.*)$/))) {
            out.push(`<div class="li" style="margin-left:${Math.min(m[1].length, 12) * 6}px">• ${inline(m[2])}</div>`);
        } else if (/^\s*(---|\*\*\*)\s*$/.test(line)) out.push("<hr>");
        else if ((m = line.match(/^>\s?(.*)$/))) out.push(`<blockquote>${inline(m[1])}</blockquote>`);
        else out.push(line.trim() ? `<div>${inline(line)}</div>` : '<div class="gap"></div>');
    });
    if (code) out.push(`<pre>${esc(code.join("\n"))}</pre>`);  // unclosed fence: still show the text
    return out.join("");
}

// flips the checkbox on one source line
export function toggleTask(src, lineNo) {
    const lines = src.split("\n");
    lines[lineNo] = lines[lineNo]?.replace(/\[([ xX])\]/, (_, c) => (c === " " ? "[x]" : "[ ]"));
    return lines.join("\n");
}
