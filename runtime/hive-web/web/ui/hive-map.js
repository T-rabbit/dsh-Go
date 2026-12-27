// 蜂巢地图：把 devices × cells 摆成一片六边形蜂巢，画三层 canvas，再叠一层 DOM 标记。
// 布局几何（compose + HiveLayout）是 hive_compose.dart / hive_layout.dart 的 1:1 移植；
// hiveLevel 与 hive_comb.dart:71-75 同式：有任务按步数，没任务在忙只给一点蜜。
//
// 动效约定：只有「有东西在动」时才 requestAnimationFrame（消息沿缝的 HiveDrop、完成环）。
// 在忙的旋转环是 CSS 动画（reduced-motion 关掉），其余全部静止绘制。

import { el, icon } from '../lib/dom.js';
import { agentIcon, userIcon, avatarFor, agentSlug } from '../lib/brand.js';
import { tx, listOf } from './hive-news.js';
import { hiveLevelOf } from './hive-live.js';

export const hiveEmptyCell = (device) => `\u0000empty:${device}`;
export const HIVE_MOST_CELLS = 10;
const ROOT3 = Math.sqrt(3);
const BLEED = 46;
const NAME_ROOM = 30;

const ADD = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const SUB = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const LEN = (a) => Math.hypot(a.x, a.y);
const DIST = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const CENTER = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const LERP = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const AVG = (list) => list.reduce((acc, at) => ({ x: acc.x + at.x, y: acc.y + at.y }), { x: 0, y: 0 });
const MIDDLE = (list) => {
  const sum = AVG(list);
  return { x: sum.x / list.length, y: sum.y / list.length };
};

const stepAt = ([q, r]) => ({ x: ROOT3 * (q + r / 2), y: 1.5 * r });

const RECT = (l, t, r, b) => ({ l, t, r, b });
const rectCenter = (c, w, h) => RECT(c.x - w / 2, c.y - h / 2, c.x + w / 2, c.y + h / 2);
const rectUnion = (a, b) => RECT(Math.min(a.l, b.l), Math.min(a.t, b.t), Math.max(a.r, b.r), Math.max(a.b, b.b));
const rectWidth = (r) => r.r - r.l;
const rectHeight = (r) => r.b - r.t;
const rectMid = (r) => ({ x: (r.l + r.r) / 2, y: (r.t + r.b) / 2 });

// hive_compose.dart 的 _combs（十种紧凑蜂巢形状）。
const COMBS = [
  [[[0, 0]]],
  [[[0, 0], [1, 0]]],
  [[[0, 0], [1, 0], [0, 1]], [[0, 0], [-1, 1], [0, 1]]],
  [[[0, 0], [1, 0], [0, 1], [1, -1]], [[0, 0], [1, 0], [0, 1], [1, 1]]],
  [[[0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]], [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1]]],
  [
    [[0, 0], [-1, 1], [0, 1], [-2, 2], [-1, 2], [0, 2]],
    [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]],
  ],
  [
    [[0, 0], [1, 0], [-1, 1], [0, 1], [1, 1], [-1, 2], [0, 2]],
    [[0, 0], [1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [2, 1]],
  ],
  [
    [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [-1, 2], [0, 2], [1, 2]],
    [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1]],
  ],
  [
    [[0, 0], [1, 0], [-1, 1], [0, 1], [1, 1], [-2, 2], [-1, 2], [0, 2], [1, 2]],
    [[0, 0], [1, 0], [2, 0], [3, 0], [-1, 1], [0, 1], [1, 1], [2, 1], [3, 1]],
  ],
  [
    [[0, 0], [1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [2, 1], [-1, 2], [0, 2], [1, 2]],
  ],
];

const APART = 2.9;
const FACING = 3.0;
const NAME_DOWN = 1.42;
const NAME_HIGH = 0.3;

class Comb {
  constructor(steps, by, wide) {
    this.steps = steps;
    this.by = by;
    this.wide = wide;
    this.spots = steps.map((step) => ADD(stepAt(step), by));
    this.middle = MIDDLE(this.spots);
    const low = Math.max(...this.spots.map((spot) => spot.y));
    const foot = this.spots.filter((spot) => spot.y > low - 0.1);
    this.name = { x: foot.reduce((sum, spot) => sum + spot.x, 0) / foot.length, y: low + NAME_DOWN };
  }
  placed(by) { return this.steps.map(([q, r]) => [q + by[0], r + by[1]]); }
  clearOf(other) {
    return this.spots.every((a) => other.spots.every((b) => DIST(a, b) > APART))
      && this._names(other) && other._names(this)
      && (Math.abs(this.name.x - other.name.x) > this.wide * 2
        || Math.abs(this.name.y - other.name.y) > 0.9);
  }
  gap(other) {
    let least = 5.0;
    for (const a of this.spots) {
      for (const b of other.spots) {
        if (Math.abs(DIST(a, b) - FACING) > 0.05) continue;
        const upper = a.y < b.y ? this : other;
        const spot = a.y < b.y ? a : b;
        const through = Math.abs(a.x - b.x) < 0.1
          && Math.abs(spot.x - upper.name.x) < 0.5
          && Math.abs(upper.name.y - spot.y - NAME_DOWN) < 0.1;
        least = Math.min(least, through ? 0.8 : 0);
      }
    }
    return least;
  }
  _names(other) {
    return other.spots.every((spot) => Math.abs(spot.y - this.name.y) > 1 + NAME_HIGH
      || Math.abs(spot.x - this.name.x) > 0.9 + this.wide);
  }
  get bounds() {
    let box = RECT(this.name.x - this.wide, this.name.y, this.name.x + this.wide, this.name.y + NAME_HIGH);
    for (const spot of this.spots) box = rectUnion(box, rectCenter(spot, ROOT3, 2));
    return box;
  }
}

function composeOnce(counts, size, largest, wide) {
  const shapes = counts.map((count) => COMBS[Math.min(Math.max(count, 1), HIVE_MOST_CELLS) - 1]);
  const chosen = [{ shape: shapes[0][0], by: [0, 0] }];
  const combOf = (each) => new Comb(each.shape, stepAt(each.by), wide);

  const worth = (combs) => {
    let box = combs[0].bounds;
    let middle = { x: 0, y: 0 };
    let cells = 0;
    for (const each of combs) {
      box = rectUnion(box, each.bounds);
      middle = { x: middle.x + each.middle.x * each.spots.length, y: middle.y + each.middle.y * each.spots.length };
      cells += each.spots.length;
    }
    const radius = Math.min(size.w / rectWidth(box), size.h / rectHeight(box));
    let v = Math.min(radius, largest) + Math.min(radius, largest * 1.4) * 0.08;
    const mid = { x: middle.x / cells, y: middle.y / cells };
    v -= DIST(mid, rectMid(box)) * 1.8;
    let slant = 0;
    let spread = 0;
    for (const each of combs) {
      for (const spot of each.spots) {
        const off = SUB(spot, mid);
        slant += off.x * off.y;
        spread += off.x * off.x + off.y * off.y;
      }
    }
    v -= (Math.abs(slant) / spread) * 22;
    for (const each of combs.slice(1)) {
      const way = SUB(each.middle, combs[0].middle);
      v -= LEN(way) * 0.9 + combs[0].gap(each);
    }
    return v;
  };

  const settle = (index) => {
    const others = chosen.filter((_, at) => at !== index).map(combOf);
    let best = -Infinity;
    let found = null;
    for (const shape of shapes[index]) {
      for (let r = -9; r <= 9; r += 1) {
        for (let q = -9 - Math.trunc(r / 2); q <= 9 - Math.trunc(r / 2); q += 1) {
          const here = new Comb(shape, stepAt([q, r]), wide);
          if (!others.every((other) => here.clearOf(other))) continue;
          const all = others.slice();
          all.splice(index, 0, here);
          const value = worth(all);
          if (value > best + 1e-6) { best = value; found = { shape, by: [q, r] }; }
        }
      }
    }
    if (!found) return;
    if (index < chosen.length) chosen[index] = found;
    else chosen.push(found);
  };

  for (let index = 1; index < shapes.length; index += 1) settle(index);
  if (shapes.length > 1 && chosen.length === shapes.length) {
    for (let round = 0; round < 2; round += 1) {
      for (let index = 0; index < shapes.length; index += 1) settle(index);
    }
  }
  const combs = chosen.map(combOf);
  return {
    devices: combs.map((each, index) => each.placed(chosen[index].by)),
    bounds: combs.map((each) => each.bounds).reduce((a, b) => rectUnion(a, b)),
  };
}

/** composeHive：给一堆设备（每个的格数）在 size 里摆出最大最匀的一片。 */
export function composeHive(counts, size, largest = 46) {
  const first = composeOnce(counts, size, largest, 1.4);
  const radius = Math.min(size.w / rectWidth(first.bounds), size.h / rectHeight(first.bounds));
  return counts.length < 2 || radius > 34 ? first : composeOnce(counts, size, largest, 50 / radius);
}

/** 六边形路径（圆角，soft 为边的比例）。返回给 canvas 用。 */
export function hexPath(c, at, radius, soft = 0.26) {
  const corners = [];
  for (let k = 0; k < 6; k += 1) {
    const angle = ((60 * k - 90) * Math.PI) / 180;
    corners.push({ x: at.x + Math.cos(angle) * radius, y: at.y + Math.sin(angle) * radius });
  }
  c.beginPath();
  for (let k = 0; k < 6; k += 1) {
    const corner = corners[k];
    const from = LERP(corner, corners[(k + 5) % 6], soft);
    const to = LERP(corner, corners[(k + 1) % 6], soft);
    if (k === 0) c.moveTo(from.x, from.y); else c.lineTo(from.x, from.y);
    c.quadraticCurveTo(corner.x, corner.y, to.x, to.y);
  }
  c.closePath();
}

class HivePath {
  constructor(points, links) {
    this.points = points;
    this.links = links ?? new Set();
    this._at = [0];
    for (let i = 1; i < points.length; i += 1) {
      this._at.push(this._at[i - 1] + DIST(points[i], points[i - 1]));
    }
  }
  get length() { return this._at[this._at.length - 1] ?? 0; }
  at(d) {
    if (this.points.length < 2) return this.points[0] ?? { x: 0, y: 0 };
    const dd = Math.min(Math.max(d, 0), this.length);
    let i = 1;
    while (i < this.points.length - 1 && this._at[i] < dd) i += 1;
    const span = this._at[i] - this._at[i - 1];
    return LERP(this.points[i - 1], this.points[i], span === 0 ? 0 : (dd - this._at[i - 1]) / span);
  }
  part(from, to) {
    // 只给绘制用：返回 {from,to} 之间的折线点。
    const out = [this.at(from)];
    for (let i = 0; i < this.points.length; i += 1) {
      if (this._at[i] > from && this._at[i] < to) out.push(this.points[i]);
    }
    out.push(this.at(to));
    return out;
  }
}

function pathThrough(corners, links) {
  const points = [corners[0]];
  for (let i = 1; i < corners.length - 1; i += 1) {
    const at = corners[i];
    const from = LERP(at, corners[i - 1], 0.42);
    const to = LERP(at, corners[i + 1], 0.42);
    for (let k = 0; k <= 5; k += 1) {
      const t = k / 5;
      points.push(LERP(LERP(from, at, t), LERP(at, to, t), t));
    }
  }
  if (corners.length > 1) points.push(corners[corners.length - 1]);
  return new HivePath(points, links);
}

export class HiveLayout {
  constructor(size, radius, origin) {
    this.size = size;
    this.radius = radius;
    this.origin = origin;
    this.cells = new Map();
    this.names = [];
    this.links = [];
    this.ghosts = [];
    this._corners = new Map();
    this._cornersOf = new Map();
    this._deviceOf = new Map();
    this._linkOf = new Map();
    this._routes = new Map();
    this._grounds = [];
    this._feet = [];
  }

  static of(size, devices, joined, largest = 46) {
    const width = size.width ?? size.w ?? 0;
    const height = size.height ?? size.h ?? 0;
    const side = 14;
    const top = 6;
    const room = { w: Math.max(40, width - side * 2), h: Math.max(40, height - top * 2) };
    const figure = composeHive(devices.map((ids) => ids.length), room, largest);
    const cells = figure.devices.flat().map(stepAt);
    let box = null;
    for (const at of cells) {
      const r = rectCenter(at, ROOT3, 2);
      box = box ? rectUnion(box, r) : r;
    }
    if (!box) box = RECT(0, 0, 1, 1);
    const radius = Math.min(
      largest,
      room.w / Math.max(rectWidth(box), rectWidth(figure.bounds)),
      (room.h - NAME_ROOM) / rectHeight(box),
    );
    const centre = rectMid(box);
    const origin = {
      x: width / 2 - centre.x * radius,
      y: (height - NAME_ROOM) / 2 - centre.y * radius + 1,
    };
    const layout = new HiveLayout({ width, height }, radius, origin);
    layout._grid();
    layout._place(devices, figure);
    layout._join(joined);
    layout._name();
    layout._haunt();
    return layout;
  }

  get heart() {
    if (this.cells.size === 0) return { x: this.size.width / 2, y: this.size.height / 2 };
    const list = [...this.cells.values()];
    const sum = AVG(list);
    return { x: sum.x / list.length, y: sum.y / list.length };
  }

  get reach() {
    const heart = this.heart;
    let far = 0;
    for (const at of this.cells.values()) far = Math.max(far, DIST(at, heart));
    return far;
  }

  _at(step) {
    const p = stepAt(step);
    return { x: this.origin.x + p.x * this.radius, y: this.origin.y + p.y * this.radius };
  }

  _key(cell, k) {
    const across = [0, 1, 1, 0, -1, -1];
    const down = [-2, -1, 1, 2, 1, -1];
    const x = 2 * cell[0] + cell[1] + across[k];
    const y = 3 * cell[1] + down[k];
    return (x + 5000) * 100000 + y + 5000;
  }

  _corner(cell, k) {
    const at = this._at(cell);
    const angle = ((60 * k - 90) * Math.PI) / 180;
    return { x: at.x + Math.cos(angle) * this.radius, y: at.y + Math.sin(angle) * this.radius };
  }

  _grid() {
    const from = Math.floor((-BLEED - this.origin.y) / (1.5 * this.radius));
    const to = Math.ceil((this.size.height + BLEED - this.origin.y) / (1.5 * this.radius));
    for (let r = from; r <= to; r += 1) {
      const left = Math.floor((-this.radius - this.origin.x) / (ROOT3 * this.radius) - r / 2);
      const right = Math.ceil((this.size.width + this.radius - this.origin.x) / (ROOT3 * this.radius) - r / 2);
      for (let q = left; q <= right; q += 1) {
        const cell = [q, r];
        const keys = [];
        for (let k = 0; k < 6; k += 1) keys.push(this._key(cell, k));
        this._grounds.push(this._at(cell));
        for (let k = 0; k < 6; k += 1) {
          let corner = this._corners.get(keys[k]);
          if (!corner) { corner = { at: this._corner(cell, k), next: new Set(), devices: new Set() }; this._corners.set(keys[k], corner); }
          corner.next.add(keys[(k + 1) % 6]);
          corner.next.add(keys[(k + 5) % 6]);
        }
      }
    }
  }

  _place(devices, figure) {
    for (let index = 0; index < figure.devices.length; index += 1) {
      const steps = figure.devices[index];
      const own = steps.map((step) => this._at(step));
      const ids = devices[index].slice(0, HIVE_MOST_CELLS);
      ids.forEach((id, n) => {
        this.cells.set(id, own[n]);
        this._deviceOf.set(id, index);
        const keys = [];
        for (let k = 0; k < 6; k += 1) keys.push(this._key(steps[n], k));
        this._cornersOf.set(id, keys);
        for (const key of keys) this._corners.get(key)?.devices.add(index);
      });
      const low = Math.max(...own.map((each) => each.y));
      const bottom = own.filter((each) => each.y > low - 1);
      this._feet.push({
        x: bottom.reduce((sum, each) => sum + each.x, 0) / bottom.length,
        y: low + this.radius + 14,
      });
    }
  }

  _footed(a, b) {
    return [0, 0.5, 1].some((t) => {
      const at = LERP(a, b, t);
      return this._feet.some((foot) => Math.abs(at.x - foot.x) < this.radius / 2 && Math.abs(at.y - foot.y) < 9);
    });
  }

  _name() {
    const need = 80;
    const high = 10;
    const inset = 12;
    for (let index = 0; index < this._feet.length; index += 1) {
      const foot = this._feet[index];
      const taken = [{ a: -Infinity, b: 6 }, { a: this.size.width - 6, b: Infinity }];
      for (const cell of this.cells.values()) {
        if (Math.abs(cell.y - foot.y) < this.radius + 6) {
          taken.push({ a: cell.x - this.radius * 0.9 - 4, b: cell.x + this.radius * 0.9 + 4 });
        }
      }
      for (const link of this.links) {
        for (let at = 0; at <= link.length; at += 3) {
          const spot = link.at(at);
          if (Math.abs(spot.y - foot.y) < high) taken.push({ a: spot.x - 8, b: spot.x + 8 });
        }
      }
      for (let other = 0; other < this._feet.length; other += 1) {
        if (other === index || Math.abs(this._feet[other].y - foot.y) > high * 2) continue;
        const middle = other < index
          ? this.names[other].at.x + this.names[other].lean * (inset + need / 2)
          : this._feet[other].x;
        taken.push({ a: middle - need / 2, b: middle + need / 2 });
      }
      taken.sort((p, q) => p.a - q.a);
      let name = null;
      let least = Infinity;
      let left = 6;
      for (const { a: from, b: to } of taken) {
        const wide = from - left;
        if (wide > 36) {
          const half = Math.min(need, wide) / 2;
          const middle = Math.min(Math.max(foot.x, left + half), from - half);
          const lost = Math.abs(middle - foot.x) + (need / 2 - half) * 4;
          if (lost < least) {
            least = lost;
            if (middle === foot.x) {
              name = { at: foot, lean: 0, room: Math.min(220, 2 * Math.min(foot.x - left, from - foot.x) + inset * 2) };
            } else if (middle > foot.x) {
              name = { at: { x: left - inset, y: foot.y }, lean: 1, room: Math.min(220, wide + inset * 2) };
            } else {
              name = { at: { x: from + inset, y: foot.y }, lean: -1, room: Math.min(220, wide + inset * 2) };
            }
          }
        }
        left = Math.max(left, to);
      }
      this.names.push(name ?? { at: foot, lean: 0, room: need + inset * 2 });
    }
  }

  _join(joined) {
    const middle = (device) => {
      const own = [];
      for (const [id, at] of this.cells) if (this._deviceOf.get(id) === device) own.push(at);
      return MIDDLE(own);
    };
    const combOf = (device) => {
      const set = new Set();
      for (const [id, keys] of this._cornersOf) if (this._deviceOf.get(id) === device) for (const key of keys) set.add(key);
      return set;
    };
    for (let index = 0; index < joined.length; index += 1) {
      const [a, b] = joined[index];
      const from = middle(a);
      const line = SUB(middle(b), from);
      const way = this._walk(combOf(a), combOf(b), (v, w) => {
        const corner = this._corners.get(w);
        const at = SUB(corner.at, from);
        const off = Math.abs(line.x * at.y - line.y * at.x) / Math.max(1, LEN(line));
        return 1 + off * 0.03
          + (this._footed(this._corners.get(v).at, corner.at) ? 2 : 0)
          + (this._linkOf.has(this._edge(v, w)) ? 3 : 0)
          + ([...corner.devices].some((device) => device !== a && device !== b) ? 5 : 0)
          + (corner.at.x < 6 || corner.at.x > this.size.width - 6 || corner.at.y < -6 || corner.at.y > this.size.height - 2 ? 20 : 0);
      });
      for (let i = 1; i < way.length; i += 1) {
        const edge = this._edge(way[i - 1], way[i]);
        if (!this._linkOf.has(edge)) this._linkOf.set(edge, index);
      }
      this.links.push(pathThrough(way.map((key) => this._corners.get(key).at), new Set([index])));
    }
  }

  static _edge(a, b) { return a < b ? `${a},${b}` : `${b},${a}`; }
  _edge(a, b) { return HiveLayout._edge(a, b); }

  route(from, to) {
    const key = `${from}\u0000${to}`;
    if (this._routes.has(key)) return this._routes.get(key);
    const a = this._cornersOf.get(from) ?? [];
    const b = this._cornersOf.get(to) ?? [];
    if (a.length === 0 || b.length === 0) {
      const only = this.cells.get(from) ?? this.cells.get(to) ?? { x: 0, y: 0 };
      const p = new HivePath([only], new Set());
      this._routes.set(key, p);
      return p;
    }
    const touching = a.some((k) => b.includes(k));
    const setA = new Set(touching ? a.filter((k) => !b.includes(k)) : a);
    const setB = new Set(touching ? b.filter((k) => !a.includes(k)) : b);
    const way = this._walk(setA, setB, (v, w) => (
      this._linkOf.has(this._edge(v, w)) ? 0.25
        : (this._corners.get(v).devices.size > 0 && this._corners.get(w).devices.size > 0 ? 1 : 40)
    ));
    const links = new Set();
    for (let i = 1; i < way.length; i += 1) {
      const link = this._linkOf.get(this._edge(way[i - 1], way[i]));
      if (link !== undefined) links.add(link);
    }
    const path = pathThrough(way.map((k) => this._corners.get(k).at), links);
    this._routes.set(key, path);
    return path;
  }

  _walk(from, to, cost) {
    const far = new Map();
    const came = new Map();
    const open = new Set();
    for (const key of from) { far.set(key, 0); open.add(key); }
    while (open.size) {
      let at = null;
      let best = Infinity;
      for (const key of open) { const d = far.get(key); if (d <= best) { best = d; at = key; } }
      if (to.has(at)) {
        const way = [at];
        for (let before = came.get(at); before !== undefined; before = came.get(before)) way.push(before);
        return way.reverse();
      }
      open.delete(at);
      for (const next of this._corners.get(at)?.next ?? []) {
        if (!this._corners.has(next)) continue;
        const d = far.get(at) + cost(at, next);
        if (d < (far.get(next) ?? Infinity)) { far.set(next, d); came.set(next, at); open.add(next); }
      }
    }
    return [from.values().next().value];
  }

  _haunt() {
    const ways = this.links.flatMap((link) => link.points);
    for (const at of this._grounds) {
      let near = Infinity;
      for (const cell of this.cells.values()) near = Math.min(near, DIST(cell, at));
      if (near < 1) continue;
      let way = Infinity;
      for (const point of ways) way = Math.min(way, DIST(point, at));
      const edge = Math.min(1, Math.max(0, (at.y + BLEED) / 80)) * Math.min(1, Math.max(0, (this.size.height + BLEED - at.y) / 80));
      this.ghosts.push({
        at,
        fade: Math.pow(Math.max(0, 1 - near / (this.radius * 7.5)), 1.4) * edge,
        edge,
        wax: Math.max(near < this.radius * 1.9 ? 0.55 : 0, way < this.radius * 1.02 ? 1 : 0) * edge,
      });
    }
  }

  hit(at) {
    for (const [key, value] of this.cells) if (DIST(value, at) < this.radius) return key;
    return null;
  }
}

export function hiveLevel(cell) { return hiveLevelOf(cell); }

function cellStateText(ctx, cell) {
  if (cell.isYou) return tx(ctx, 'hiveOnline');
  if (cell.waiting) return tx(ctx, 'hiveWaitsForYou');
  if (cell.task) return cell.task.title ?? '';
  return cell.busy ? tx(ctx, 'hiveBusy') : tx(ctx, 'hiveIdle');
}

function cellNoteText(ctx, cell) {
  if (cell.isYou) return null;
  if (cell.task) return cell.task.title ?? null;
  if (cell.waiting) return tx(ctx, 'roomYourCall');
  if (!cell.busy) return null;
  if (cell.doing) return cell.doing.title || cell.doing.name || null;
  return tx(ctx, 'hiveBusy');
}

// ---------------------------------------------------------------- 颜色与绘制

function parseColor(color) {
  const text = String(color || '').trim();
  if (!text) return null;
  if (text[0] === '#') {
    const hex = text.slice(1);
    if (hex.length === 3) return { r: parseInt(hex[0] + hex[0], 16), g: parseInt(hex[1] + hex[1], 16), b: parseInt(hex[2] + hex[2], 16) };
    if (hex.length >= 6) return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
    return null;
  }
  const hit = text.match(/^rgba?\(([^)]+)\)/);
  if (!hit) return null;
  const [r, g, b] = hit[1].split(',').map((part) => parseFloat(part));
  return { r, g, b };
}

function rgba(color, alpha) {
  const parsed = parseColor(color);
  if (!parsed) return color;
  return `rgba(${parsed.r},${parsed.g},${parsed.b},${Math.max(0, Math.min(1, alpha))})`;
}

const FALLBACK_PALETTE = {
  light: {
    honey: '#e5a13a', honeyIn: '#f6c453', honeyInk: '#6b4a00', accent: '#0a84ff',
    ghost: '#b9b6ae', cell: '#fdf8ea', cellFoot: '#efe0bd', ink: '#1d1d1f', shadow: '#8a6a18',
  },
  dark: {
    honey: '#e0a63c', honeyIn: '#e9b04a', honeyInk: '#ffe08a', accent: '#409cff',
    ghost: '#4c4a45', cell: '#2a2825', cellFoot: '#1e1c19', ink: '#f5f5f7', shadow: '#000000',
  },
};

function readPalette(node) {
  const cs = getComputedStyle(node);
  const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  const fallback = dark ? FALLBACK_PALETTE.dark : FALLBACK_PALETTE.light;
  const take = (names, key) => {
    for (const name of names) {
      const value = (cs.getPropertyValue(name) || '').trim();
      if (value) return value;
    }
    return fallback[key];
  };
  return {
    dark,
    honey: take(['--hive-honey', '--honey'], 'honey'),
    honeyIn: take(['--hive-honey-in', '--honey-soft', '--hive-honey'], 'honeyIn'),
    honeyInk: take(['--hive-honey-ink', '--honey-ink'], 'honeyInk'),
    accent: take(['--hive-accent', '--accent'], 'accent'),
    ghost: take(['--hive-ghost'], 'ghost'),
    cell: take(['--hive-cell'], 'cell'),
    cellFoot: take(['--hive-cell-foot'], 'cellFoot'),
    ink: take(['--hive-ink', '--ink'], 'ink'),
    shadow: take(['--shadow'], 'shadow'),
  };
}

function trimPath(c, path, from, to) {
  const points = path.part(from, to);
  if (!points.length) return;
  c.beginPath();
  c.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) c.lineTo(points[i].x, points[i].y);
}

function drawGround(c, layout, pal, nests) {
  c.clearRect(0, 0, layout.size.width, layout.size.height);
  for (const nest of nests) {
    if (!(nest.reach > 0)) continue;
    const alpha = pal.dark ? 0.05 : 0.07;
    const g = c.createRadialGradient(nest.at.x, nest.at.y, 0, nest.at.x, nest.at.y, nest.reach);
    g.addColorStop(0, rgba(pal.honey, alpha));
    g.addColorStop(0.5, rgba(pal.honey, alpha * 0.42));
    g.addColorStop(1, rgba(pal.honey, 0));
    c.fillStyle = g;
    c.beginPath();
    c.arc(nest.at.x, nest.at.y, nest.reach, 0, Math.PI * 2);
    c.fill();
  }
  for (const ghost of layout.ghosts) {
    const fade = ghost.fade, wax = ghost.wax;
    if (fade < 0.02 && wax < 0.02) continue;
    hexPath(c, ghost.at, layout.radius - 2.5);
    c.fillStyle = rgba('#ffffff', (pal.dark ? 0.016 : 0.16) * fade + (pal.dark ? 0.02 : 0.2) * wax);
    c.fill();
    c.strokeStyle = rgba(pal.ghost, (pal.dark ? 0.05 : 0.055) * fade + 0.03 * wax);
    c.lineWidth = 0.8;
    c.stroke();
  }
}

function drawCells(c, layout, pal, model, picked) {
  const w = layout.size.width, h = layout.size.height;
  c.clearRect(0, 0, w, h);
  const radius = layout.radius;

  // 设备之间的路：一条蜜色的光。
  for (const link of layout.links) {
    if (link.length < 1) continue;
    trimPath(c, link, 0, link.length);
    c.strokeStyle = rgba(pal.honey, pal.dark ? 0.09 : 0.11);
    c.lineWidth = 9;
    c.lineCap = 'round';
    c.stroke();
    c.strokeStyle = rgba(pal.honey, pal.dark ? 0.5 : 0.52);
    c.lineWidth = 2.6;
    c.stroke();
  }

  const byId = new Map(listOf(model.cells).map((cell) => [cell.id, cell]));
  const drawOneCell = (id, at, cell, elevated) => {
    const outer = (radius - 2.2) * (elevated ? 1.14 : 1);

    if (elevated) {
      c.save();
      c.shadowColor = rgba(pal.dark ? '#000000' : pal.accent, pal.dark ? 0.52 : 0.24);
      c.shadowBlur = 18;
      c.shadowOffsetY = 6;
      hexPath(c, at, outer);
      const lift = c.createLinearGradient(0, at.y - outer, 0, at.y + outer);
      lift.addColorStop(0, pal.dark ? '#35322e' : '#ffffff');
      lift.addColorStop(1, pal.cell);
      c.fillStyle = lift;
      c.fill();
      c.restore();
    } else {
      // 格身：上亮下暗的整块六边形。
      hexPath(c, at, outer);
      const body = c.createLinearGradient(0, at.y - outer, 0, at.y + outer);
      body.addColorStop(0, pal.cell);
      body.addColorStop(1, pal.cellFoot);
      c.fillStyle = body;
      c.fill();
    }

    if (cell.waiting) {
      c.fillStyle = rgba(pal.accent, pal.dark ? 0.2 : 0.09);
      c.fill();
    }

    const level = hiveLevel(cell);
    if (level > 0.004 && !cell.waiting) {
      const full = level * 0.78 + 0.16 * Math.min(1, Math.max(0, level) / 0.06);
      const foot = at.y + outer;
      const top = foot - full * outer * 2;
      c.save();
      hexPath(c, at, outer);
      c.clip();
      const honeyGrad = c.createLinearGradient(0, top, 0, foot);
      honeyGrad.addColorStop(0, rgba(pal.honeyIn, pal.dark ? 0.55 : 0.66));
      honeyGrad.addColorStop(1, rgba(pal.honeyIn, pal.dark ? 0.82 : 0.96));
      c.fillStyle = honeyGrad;
      c.fillRect(at.x - outer, top, outer * 2, foot - top + 2);
      c.restore();
    }

    if (cell.waiting) {
      c.save();
      hexPath(c, at, outer);
      c.clip();
      c.fillStyle = rgba(pal.accent, 0.85);
      c.fillRect(at.x - outer, at.y + outer * 0.25, outer * 2, outer);
      c.restore();
    }

    // 格沿：上缘受光，下缘变暗。
    hexPath(c, at, outer - 0.7);
    c.strokeStyle = rgba(pal.dark ? '#000000' : '#ffffff', pal.dark ? 0.26 : 0.9);
    c.lineWidth = elevated ? 1.6 : 1.2;
    c.stroke();

    if (elevated) {
      hexPath(c, at, outer + 2);
      c.strokeStyle = rgba(pal.accent, 0.45);
      c.lineWidth = 2;
      c.stroke();
    }
  };

  let pickedDraw = null;
  for (const [id, at] of layout.cells) {
    const cell = byId.get(id);
    if (!cell) continue;
    if (picked === id) { pickedDraw = [id, at, cell]; continue; }
    drawOneCell(id, at, cell, false);
  }
  if (pickedDraw) drawOneCell(pickedDraw[0], pickedDraw[1], pickedDraw[2], true);
}

function drawOverlay(c, layout, pal, model, anim) {
  c.clearRect(0, 0, layout.size.width, layout.size.height);
  const now = anim.now;

  for (const ring of anim.rings) {
    const at = layout.cells.get(ring.cell);
    if (!at) continue;
    const age = (now - ring.start) / 1500;
    if (age < 0 || age > 1) continue;
    const reach = layout.radius * 1.2 + (1 - Math.pow(1 - age, 2)) * layout.radius * 6.4;
    c.strokeStyle = rgba(pal.honey, (1 - age) * (pal.dark ? 0.3 : 0.45));
    c.lineWidth = 2.2;
    hexPath(c, at, reach);
    c.stroke();
  }

  for (const drop of anim.drops) {
    const t = (now - drop.start) / drop.span;
    if (t < 0) continue;
    const distance = drop.path.length * (t * t * (3 - 2 * t));
    const at = drop.path.at(distance);
    const clear = Math.min(Math.min(1, t / 0.08), Math.min(1, (1 - t) / 0.05));
    const long = Math.min(distance, 46 * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, t))));
    const tail = drop.path.at(Math.max(0, distance - long));
    c.strokeStyle = rgba(pal.honey, clear * 0.9);
    c.lineWidth = 3.4;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(tail.x, tail.y);
    c.lineTo(at.x, at.y);
    c.stroke();

    const glow = c.createRadialGradient(at.x, at.y, 0, at.x, at.y, 13);
    glow.addColorStop(0, rgba(pal.honey, clear * 0.55));
    glow.addColorStop(1, rgba(pal.honey, 0));
    c.fillStyle = glow;
    c.beginPath(); c.arc(at.x, at.y, 13, 0, Math.PI * 2); c.fill();
    c.fillStyle = rgba(pal.honey, clear);
    c.beginPath(); c.arc(at.x, at.y, 3.7, 0, Math.PI * 2); c.fill();
    c.fillStyle = rgba('#ffffff', clear);
    c.beginPath(); c.arc(at.x, at.y, 2.1, 0, Math.PI * 2); c.fill();
  }
}

// ---------------------------------------------------------------- 组件

export function createHiveMap(ctx, handlers = {}) {
  const root = el('div', 'hv-map');
  const cGround = el('canvas', 'hv-map__ground');
  const cCells = el('canvas', 'hv-map__cells');
  const cOverlay = el('canvas', 'hv-map__overlay');
  const marks = el('div', 'hv-map__marks');
  const names = el('div', 'hv-map__names');
  root.append(cGround, cCells, marks, cOverlay, names);

  let state = { model: null, picked: null, device: null, roomy: false, cover: 0 };
  let layout = null;
  let layoutKey = '';
  let w = 0;
  let h = 0;
  let dpr = 1;
  let gctx = null;
  let cctx = null;
  let octx = null;
  let seen = new Set();
  let seeded = false;
  let raf = 0;
  let anim = { now: 0, drops: [], rings: [] };
  let nests = [];
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  let reduced = !!(mq && mq.matches);

  const onMq = () => { reduced = !!(mq && mq.matches); if (reduced) { anim.drops = []; anim.rings = []; drawAll(); } };
  if (mq && mq.addEventListener) mq.addEventListener('change', onMq);

  function deviceKey(device) { return device && (device.id ?? device.host ?? device.name); }
  function cellDeviceIndex(cell) {
    const devices = listOf(state.model && state.model.devices);
    return devices.findIndex((device) => deviceKey(device) === cell.host);
  }

  function measure() {
    const width = root.clientWidth || 0;
    const height = root.clientHeight || 0;
    const nextW = width || 360;
    const nextH = height || 300;
    if (nextW === w && nextH === h) return;
    w = nextW; h = nextH;
    dpr = Math.min(2, (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1) || 1);
    for (const canvas of [cGround, cCells, cOverlay]) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.setProperty('width', `${w}px`);
      canvas.style.setProperty('height', `${h}px`);
    }
    gctx = cGround.getContext('2d');
    cctx = cCells.getContext('2d');
    octx = cOverlay.getContext('2d');
    for (const c of [gctx, cctx, octx]) c.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function ensureLayout() {
    if (!state.model) return null;
    const devices = listOf(state.model.devices);
    const cells = listOf(state.model.cells);
    if (!devices.length) { layout = null; layoutKey = ''; nests = []; return null; }
    if (w === 0) measure();
    const youCell = cells.find((cell) => cell.isYou);
    const lists = devices.map((_, index) => {
      const ids = cells.filter((cell) => cellDeviceIndex(cell) === index).map((cell) => cell.id);
      if (index === 0 && youCell) ids.unshift(youCell.id);
      return ids.length ? ids.slice(0, HIVE_MOST_CELLS) : [hiveEmptyCell(index)];
    });
    const key = `${w}x${h}|${state.roomy ? 1 : 0}|${lists.map((ids) => ids.join(',')).join(';')}`;
    if (key === layoutKey && layout) return layout;
    layoutKey = key;
    const joined = [];
    for (let i = 1; i < lists.length; i += 1) joined.push([0, i]);
    layout = HiveLayout.of({ width: w, height: h }, lists, joined, state.roomy ? 56 : 46);
    nests = [];
    for (let index = 0; index < lists.length; index += 1) {
      const spots = [];
      for (const [id, at] of layout.cells) {
        if (id === hiveEmptyCell(index) || layout._deviceOf.get(id) === index) spots.push(at);
      }
      if (!spots.length) continue;
      const at = MIDDLE(spots);
      nests.push({ at, reach: Math.max(...spots.map((spot) => DIST(spot, at))) + layout.radius * 2.6 });
    }
    drawAll();
    return layout;
  }

  function companyOf() {
    const picked = state.picked;
    if (picked != null) {
      const out = new Set([picked]);
      for (const room of listOf(state.model.rooms)) {
        const ids = room && room.cells ? Object.values(room.cells) : [];
        if (ids.includes(picked)) for (const id of ids) out.add(id);
      }
      return out;
    }
    if (state.device != null) {
      return new Set(listOf(state.model.cells).filter((cell) => cell.host === state.device).map((cell) => cell.id));
    }
    return null;
  }

  function buildMarks() {
    marks.replaceChildren();
    names.replaceChildren();
    if (!layout) return;
    const model = state.model;
    const devices = listOf(model.devices);
    const company = companyOf();

    for (const cell of listOf(model.cells)) {
      const at = layout.cells.get(cell.id);
      if (!at) continue;
      const r = layout.radius;
      const button = el('button', 'hv-cell');
      button.type = 'button';
      button.dataset.cell = cell.id;
      button.style.setProperty('left', `${(at.x - r).toFixed(1)}px`);
      button.style.setProperty('top', `${(at.y - r).toFixed(1)}px`);
      button.style.setProperty('width', `${(r * 2).toFixed(1)}px`);
      button.style.setProperty('height', `${(r * 2).toFixed(1)}px`);
      button.style.setProperty('--hv-r', `${r.toFixed(1)}px`);
      const device = devices[cellDeviceIndex(cell)] ?? null;
      button.setAttribute('aria-label', [cell.name, device ? device.name : '', cellStateText(ctx, cell)].filter(Boolean).join(ctx.lang === 'en' ? ', ' : '，'));
      if (cell.isYou) button.classList.add('hv-cell--you');
      if (cell.waiting) button.classList.add('hv-cell--waiting');
      if (cell.busy && !cell.waiting) button.classList.add('hv-cell--busy');
      if (cell.asked && !cell.waiting) button.classList.add('hv-cell--asked');
      if (state.picked === cell.id) button.classList.add('hv-cell--picked');
      if (company && !company.has(cell.id)) button.classList.add('hv-cell--dim');

      const glyph = el('span', 'hv-cell__glyph');
      const agentId = cell.agent ?? cell.id ?? cell.name;
      glyph.append(avatarFor(agentId, !!cell.isYou, Math.max(24, Math.round(r * 0.62))));
      button.append(glyph);
      const note = r >= 33 ? cellNoteText(ctx, cell) : null;
      if (note) button.append(el('span', 'hv-cell__note', note));
      if (cell.waiting) button.append(el('span', 'hv-cell__q', '?'));
      if (cell.busy && !cell.waiting) button.append(el('span', 'hv-cell__ring'));
      if (cell.asked && !cell.waiting) {
        const dots = el('span', 'hv-cell__dots');
        dots.append(el('i'), el('i'), el('i'));
        button.append(dots);
      }
      button.addEventListener('click', (event) => { event.stopPropagation(); handlers.onPick && handlers.onPick(cell.id); });
      marks.append(button);
    }

    for (let index = 0; index < devices.length; index += 1) {
      const at = layout.cells.get(hiveEmptyCell(index));
      if (!at) continue;
      const r = layout.radius;
      const button = el('button', 'hv-cell hv-cell--empty');
      button.type = 'button';
      button.style.setProperty('left', `${(at.x - r).toFixed(1)}px`);
      button.style.setProperty('top', `${(at.y - r).toFixed(1)}px`);
      button.style.setProperty('width', `${(r * 2).toFixed(1)}px`);
      button.style.setProperty('height', `${(r * 2).toFixed(1)}px`);
      button.setAttribute('aria-label', `${devices[index].name ?? ''}，${tx(ctx, 'hiveConnected')}`);
      button.append(icon('hive', Math.round(r * 0.66)));
      if (state.device === deviceKey(devices[index])) button.classList.add('hv-cell--picked');
      button.addEventListener('click', (event) => { event.stopPropagation(); handlers.onPickDevice && handlers.onPickDevice(deviceKey(devices[index])); });
      marks.append(button);
    }

    for (let index = 0; index < layout.names.length; index += 1) {
      const name = layout.names[index];
      const device = devices[index];
      if (!name || !device) continue;
      const button = el('button', 'hv-devname');
      button.type = 'button';
      button.append(icon('laptop', 14), el('span', 'hv-devname__text', device.name ?? deviceKey(device) ?? ''));
      button.style.setProperty('left', `${(name.at.x - (name.room * (1 - name.lean)) / 2).toFixed(1)}px`);
      button.style.setProperty('top', `${(name.at.y - 18 + layout.radius * 0.06).toFixed(1)}px`);
      button.style.setProperty('width', `${name.room.toFixed(1)}px`);
      button.style.setProperty('text-align', name.lean === 1 ? 'left' : name.lean === -1 ? 'right' : 'center');
      button.classList.toggle('hv-devname--picked', state.device === deviceKey(device));
      button.addEventListener('click', (event) => { event.stopPropagation(); handlers.onPickDevice && handlers.onPickDevice(deviceKey(device)); });
      names.append(button);
    }
  }

  function drawAll() {
    if (!layout || !gctx) return;
    const pal = readPalette(root);
    drawGround(gctx, layout, pal, nests);
    drawCells(cctx, layout, pal, state.model, state.picked);
    drawOverlay(octx, layout, pal, state.model, anim);
  }

  function showEvent(event) {
    if (!layout) return;
    const from = event.by ?? event.from;
    if (event.kind === 'say') {
      const tos = Array.isArray(event.to) ? event.to : [];
      tos.forEach((to, index) => {
        if (from === to || !layout.cells.has(from) || !layout.cells.has(to)) return;
        const path = layout.route(from, to);
        if (reduced) { anim.rings.push({ cell: to, start: performance.now() }); return; }
        anim.drops.push({
          path,
          to,
          start: performance.now() + index * 90,
          span: Math.min(1400, 460 + path.length * 3.6),
        });
      });
    } else if (event.kind === 'done') {
      anim.rings.push({ cell: from, start: performance.now() + (reduced ? 0 : 380) });
    }
  }

  function diffEvents() {
    anim.now = performance.now();
    const events = listOf(state.model && state.model.events);
    if (!seeded) { seeded = true; seen = new Set(events.map((event) => event.id)); return; }
    const fresh = events.filter((event) => !seen.has(event.id));
    const back = events.length < seen.size;
    if (back) { anim.drops = []; anim.rings = []; }
    else if (fresh.length && fresh.length <= 6) {
      const ordered = fresh.slice().sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
      for (const event of ordered) showEvent(event);
    }
    if (back || fresh.length) seen = new Set(events.map((event) => event.id));
    schedule();
  }

  function frame(ts) {
    raf = 0;
    anim.now = ts;
    for (let i = anim.drops.length - 1; i >= 0; i -= 1) {
      const drop = anim.drops[i];
      if (ts >= drop.start + drop.span) {
        anim.drops.splice(i, 1);
        anim.rings.push({ cell: drop.to, start: ts });
      }
    }
    anim.rings = anim.rings.filter((ring) => ts - ring.start < 1500);
    drawOverlay(octx, layout, readPalette(root), state.model, anim);
    if (anim.drops.length || anim.rings.length) raf = requestAnimationFrame(frame);
  }

  function schedule() {
    if (raf) return;
    if (reduced) return;
    if (!anim.drops.length && !anim.rings.length) return;
    anim.now = performance.now();
    raf = requestAnimationFrame(frame);
  }

  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(() => { measure(); ensureLayout(); buildMarks(); drawAll(); });
    observer.observe(root);
  }

  root.addEventListener('click', (event) => {
    if (event.target === root) handlers.onPick && handlers.onPick(null);
  });

  function update(next = {}) {
    if ('model' in next && next.model) state.model = next.model;
    if ('picked' in next) state.picked = next.picked ?? null;
    if ('device' in next) state.device = next.device ?? null;
    if ('roomy' in next) state.roomy = !!next.roomy;
    if ('cover' in next) state.cover = Number(next.cover) || 0;
    if (!state.model) return;
    measure();
    ensureLayout();
    diffEvents();
    buildMarks();
    drawAll();
    schedule();
  }

  return {
    el: root,
    update,
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      if (observer) observer.disconnect();
      if (mq && mq.removeEventListener) mq.removeEventListener('change', onMq);
      root.remove();
    },
  };
}

export default createHiveMap;
