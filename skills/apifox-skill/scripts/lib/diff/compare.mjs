/** 对象按键、数组按下标比较。undefined 表示该侧没有此节点，null 是实际值。 */
export const object = (v) => v !== null && typeof v === "object";
export const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);

// 沿用新版本的键顺序，旧版独有的键尽量跟随原来的相邻项。
function keys(a, b) {
  const out = [],
    pending = new Map();
  let removed = [];
  for (const key of Object.keys(a)) {
    if (!Object.hasOwn(b, key)) removed.push(key);
    else if (removed.length) {
      pending.set(key, removed);
      removed = [];
    }
  }
  for (const key of Object.keys(b)) {
    if (pending.has(key)) for (const k of pending.get(key)) out.push(k);
    out.push(key);
  }
  return out.concat(removed);
}

export function compare(before, after) {
  const rows = [],
    changes = [];
  function walk(
    a,
    b,
    path = [],
    array = false,
    comma = [false, false],
    parentChange,
  ) {
    const added = a === undefined,
      removed = b === undefined;
    const replaced =
      !added &&
      !removed &&
      (object(a) !== object(b) || Array.isArray(a) !== Array.isArray(b));
    let change = parentChange;
    if (!change && (added || removed || replaced || (!object(a) && a !== b))) {
      change = {
        id: changes.length,
        kind: added ? "add" : removed ? "remove" : "edit",
        path,
        left: a,
        right: b,
      };
      changes.push(change);
    }
    // 容器类型改变时，分开展示完整的删除、添加块，仍归为同一处修改。
    if (replaced) {
      walk(a, undefined, path, array, comma, change);
      walk(undefined, b, path, array, comma, change);
      return;
    }
    const props = {
      a,
      b,
      key: path.at(-1),
      depth: path.length,
      array,
      comma,
      change,
    };
    const children = object(a) || object(b);
    const left = a ?? {},
      right = b ?? {};
    const order = children ? keys(left, right) : [];
    if (!order.length) {
      rows.push({
        ...props,
        part: children ? "empty" : "value",
        context: !change,
      });
      return;
    }
    const opening = { ...props, part: "open" };
    rows.push(opening);
    const start = changes.length;
    let nl = Object.keys(left).length,
      nr = Object.keys(right).length;
    for (const key of order) {
      const l = own(left, key),
        r = own(right, key);
      walk(
        l,
        r,
        [...path, key],
        Array.isArray(a ?? b),
        [l !== undefined && --nl > 0, r !== undefined && --nr > 0],
        change,
      );
    }
    // 仅看变更时保留所有祖先，避免看不出同名字段属于哪个对象。
    opening.context = !change && changes.length === start;
    rows.push({ ...opening, part: "close" });
  }
  walk(before, after);
  return { rows, changes };
}
