// Claude's drawing layer: notes, labels, text, arrows, boxes, circles and checklists
// anywhere on the screen. Clicks always pass straight through it.
const layer = document.getElementById("layer");
const svg = document.getElementById("lines");
const items = new Map();

const COLORS = { red: "#ff4d4f", blue: "#3b82f6", green: "#22c55e", yellow: "#facc15", orange: "#d97757", teal: "#6CC5B8", purple: "#a855f7", white: "#ffffff", black: "#111111", pink: "#ec4899" };
const color = (c) => COLORS[String(c || "").toLowerCase()] || (/^#[0-9a-f]{3,8}$/i.test(c || "") ? c : null);

function remove(id) {
  const it = items.get(id);
  if (!it) return;
  for (const el of it) { el.classList?.add("out"); setTimeout(() => el.remove(), 300); }
  items.delete(id);
}

function add(d) {
  if (d.id && items.has(d.id)) remove(d.id); // same id = replace (e.g. update a score)
  const els = [];
  const c = color(d.color);
  const size = ["small", "large", "huge"].includes(d.size) ? d.size : "";
  if (d.kind === "arrow" || d.kind === "line") {
    const l = document.createElementNS("http://www.w3.org/2000/svg", "line");
    l.setAttribute("x1", d.x); l.setAttribute("y1", d.y); l.setAttribute("x2", d.x2 ?? d.x + 80); l.setAttribute("y2", d.y2 ?? d.y);
    l.setAttribute("stroke", c || COLORS.teal); l.setAttribute("stroke-width", size === "large" ? 6 : 4); l.setAttribute("stroke-linecap", "round");
    if (d.kind === "arrow") l.setAttribute("marker-end", "url(#head)");
    l.classList.add("item");
    svg.append(l); els.push(l);
  } else if (d.kind === "answer") {
    const el = document.createElement("div");
    el.className = "item answer";
    const pos = { "bottom-right": ["right", "bottom"], "bottom-left": ["left", "bottom"], "top-right": ["right", "top"], "top-left": ["left", "top"] }[d.corner];
    if (pos) { el.style[pos[0]] = "28px"; el.style[pos[1]] = pos[1] === "bottom" ? "72px" : "90px"; }
    else { el.style.left = "50%"; el.style.top = "40%"; el.style.transform = "translate(-50%, -50%)"; }
    el.textContent = String(d.text ?? "");
    layer.append(el); els.push(el);
    clearTimeout(window.__answerTimer);
    window.__answerTimer = setTimeout(() => remove(d.id), (d.seconds || 8) * 1000);
  } else {
    const el = document.createElement("div");
    el.className = `item ${d.kind} ${size}`;
    el.style.left = `${d.x}px`; el.style.top = `${d.y}px`;
    if (d.kind === "box" || d.kind === "circle") {
      el.style.width = `${Math.max(8, d.w ?? 120)}px`; el.style.height = `${Math.max(8, d.h ?? 80)}px`;
      el.style.color = c || COLORS.teal;
    } else if (d.kind === "checklist") {
      if (d.text) { const t = document.createElement("div"); t.className = "t"; t.textContent = d.text; el.append(t); }
      for (const it of d.items || []) {
        const r = document.createElement("div"); r.className = `row${it.done ? " done" : ""}`;
        const b = document.createElement("span"); b.className = "b"; b.textContent = it.done ? "☑" : "☐";
        r.append(b, document.createTextNode(String(it.text ?? "")));
        el.append(r);
      }
    } else {
      el.textContent = String(d.text ?? "");
      if (d.kind === "text") el.style.color = c || "#111";
      else if (c) { el.style.background = c; el.style.color = ["yellow", "white"].includes(String(d.color).toLowerCase()) ? "#111" : "#fff"; }
    }
    layer.append(el); els.push(el);
  }
  items.set(d.id, els);
}

window.overlay.onCommand((cmd) => {
  if (cmd.op === "add") add(cmd.item);
  else if (cmd.op === "remove") remove(cmd.id);
  else if (cmd.op === "clear") for (const id of [...items.keys()]) remove(id);
});
