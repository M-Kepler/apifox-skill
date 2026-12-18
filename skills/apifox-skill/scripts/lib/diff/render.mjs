/** 仅接收分组、标签和 JSON 值。模板和脚本固定，输入只进入转义后的文本位置。 */
import { readFileSync } from "node:fs";
import { compare, object } from "./compare.mjs";

const template = readFileSync(
  new URL("./template.html", import.meta.url),
  "utf8",
);
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const only = (mode, s) => (s ? `<span class="${mode}">${s}</span>` : "");
const json = JSON.stringify;
const both = (y, j) => (y === j ? j : only("y", y) + only("j", j));

function yamlToken(s) {
  return /^[\p{L}_$][\p{L}\p{N}_./$-]*$/u.test(s) &&
    !/^(null|true|false|yes|no|on|off|y|n)$/i.test(s)
    ? s
    : json(s);
}

// 只给不相同的中间部分着色，避免把 UTF-16 代理对切开。
function highlight(s, t) {
  if (t === undefined || t === s) return esc(s);
  const a = Array.from(s),
    b = Array.from(t),
    n = Math.min(a.length, b.length);
  let l = 0,
    r = 0;
  while (l < n && a[l] === b[l]) l++;
  while (r < n - l && a[a.length - 1 - r] === b[b.length - 1 - r]) r++;
  const take = (i, j) => esc(a.slice(i, j).join(""));
  return (
    take(0, l) + `<mark>${take(l, a.length - r)}</mark>` + take(a.length - r)
  );
}
function scalar(v, other) {
  const value = json(v),
    peer = json(other);
  const plain = typeof v === "string" ? yamlToken(v) : value;
  const alt = typeof other === "string" ? yamlToken(other) : peer;
  const code = both(highlight(plain, alt), highlight(value, peer));
  return `<span class="${typeof v === "string" ? "str" : "literal"}">${code}</span>`;
}
function keyText(key, arr) {
  if (key === undefined) return "";
  if (arr) return only("y", "- ");
  return `<span class="key">${both(esc(yamlToken(key)), esc(json(key)))}</span>: `;
}

function renderSide(row, side, lines) {
  const { a, b, part, depth, change } = row;
  const value = side ? b : a;
  if (value === undefined) return '<div class="pad"></div>';
  const ending = part === "close";
  const opening = part === "open";
  const prefix = ending ? "" : keyText(row.key, row.array);
  const braces = Array.isArray(value) ? "[]" : "{}";
  const body =
    part === "value"
      ? scalar(value, side ? a : b)
      : opening
        ? braces[0]
        : ending
          ? braces[1]
          : braces;
  const comma = !opening && row.comma[side] ? "," : "";
  const j = "  ".repeat(depth) + prefix + body + comma;
  let y = "";
  if (!ending) {
    const empty = opening && !Object.keys(value).length;
    if (!opening || depth || empty)
      y =
        "  ".repeat(Math.max(0, depth - 1)) +
        prefix +
        (empty ? braces : opening ? "" : body);
  }
  const number = both(y ? String(++lines.yaml) : "", String(++lines.json));
  const sign = change ? (side ? "+" : "−") : "";
  const style = change ? (side ? "ins" : "del") : "";
  return `<div class="cell ${style}"><i>${number}</i><b>${sign}</b><code>${both(y, j)}</code></div>`;
}

function renderRows(rows) {
  const lines = [
    { yaml: 0, json: 0 },
    { yaml: 0, json: 0 },
  ];
  return rows
    .map((row) => {
      const { change, a, b } = row;
      const classes = [
        "line",
        a === undefined
          ? "plus"
          : b === undefined
            ? "minus"
            : change
              ? "edit"
              : "same",
      ];
      if (row.context) classes.push("context");
      if (
        row.part === "close" ||
        (row.part === "open" &&
          !row.depth &&
          [a, b].every((x) => x === undefined || Object.keys(x).length))
      )
        classes.push("j");
      const id = change ? ' data-n="' + change.id + '"' : "";
      return `<div class="${classes.join(" ")}"${id}>${renderSide(row, 0, lines[0])}${renderSide(row, 1, lines[1])}</div>`;
    })
    .join("");
}

function labelValue(value) {
  const t = json(value);
  return t.length > 32 ? t.slice(0, 29) + "…" : t;
}
const caret =
  '<svg class="caret" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m5 3 5 5-5 5"/></svg>';
function navButton(change, id, label) {
  const { kind, left, right } = change;
  const value =
    kind === "edit" && !object(left) && !object(right)
      ? `<s>${esc(labelValue(left))}</s> → <em>${esc(labelValue(right))}</em>`
      : "";
  return `<button class="pill ${kind}" data-go="${id}" data-num="${change.id}" aria-pressed="false"><strong>${{ edit: "修改", add: "新增", remove: "删除" }[kind]}</strong><code>${esc(label)}</code>${value}</button>`;
}

function renderRelated(links, groups, heading) {
  if (!links.length) return "";
  const cards = links
    .map(({ tag, name, summary, caption, locations }) => {
      const detail = locations
        .map(
          ({ index, where }) =>
            `<div class="subhead">${esc(where)} → <b>${esc(groups[index].label)}</b></div><div class="slot" data-id="${index}"></div>`,
        )
        .join("");
      return `<details class="box related"><summary>${caret}<b class="method ${esc(tag)}">${esc(tag)}</b><code>${esc(name)}</code>
      <span>${esc(summary ?? "")}</span><small>${esc(caption)}</small></summary>${detail}</details>`;
    })
    .join("");
  return `<section id="impact"><div class="title"><h2>${esc(heading)} · ${links.length}</h2><span>展开查看引用的变更，不重复计数</span><button id="expand">全部展开</button></div>${cards}</section>`;
}
export function renderDiff({
  title,
  caption,
  leftName,
  rightName,
  groups,
  links = [],
  heading = "引用位置",
  fieldName = (path) => path.join("."),
}) {
  const changes = [];
  const cards = groups
    .map((g, i) => {
      const diff = compare(g.before, g.after);
      for (const c of diff.changes) {
        const field = fieldName(c.path);
        const label =
          field && groups.length > 1
            ? g.label + " · " + field
            : field || g.label;
        changes.push(navButton(c, i, label));
      }
      return `<details id="g${i}" class="box" ${i === 0 ? "open" : ""}>
      <summary>${caret}<b>${esc(g.label)}</b><small>${esc(g.ref)}</small><span class="tot">${diff.changes.length} 处变更</span></summary>
      <div class="codegrid">${renderRows(diff.rows)}</div></details>`;
    })
    .join("");
  const comparison = groups.length
    ? `<nav><div class="pills"><b>${changes.length} 处变更</b>${changes.slice(0, 8).join("")}${changes.length > 8 ? '<button id="more">其余 ' + (changes.length - 8) + " 处</button>" : ""}</div>
<div class="tools"><label><input id="only" type="checkbox">仅看变更</label><div class="switch"><button data-mode="yaml" aria-pressed="true">YAML</button><button data-mode="json" aria-pressed="false">JSON</button></div></div></nav>
${changes.length > 8 ? '<div class="pills" hidden id="rest">' + changes.slice(8).join("") + "</div>" : ""}
<section id="models">${cards}</section>`
    : '<div class="empty">未发现内容变更</div>';
  const values = {
    title: esc(title),
    leftName: esc(leftName),
    rightName: esc(rightName),
    caption: esc(caption),
    comparison,
    related: renderRelated(links, groups, heading),
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]);
}
