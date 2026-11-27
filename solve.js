// Fast drop-in for makefun-diff 1.0.0.
//
// Returns exactly the same patch as makefun-diff 1.0.0 for every input:
// same line rule (split on '\n' only, newline-or-absence part of a line),
// same edit script (common prefix, then common suffix, then Myers's greedy
// search that keeps the furthest point per diagonal, deletion preferred over
// insertion on ties, no edge pruning, every snake followed to its end), and
// the same patch format. Only the machinery is faster: lines are interned
// to integer ids, the Myers search runs on flat Int32Array V-vectors with a
// per-depth trace and a backtrack (no linked-list path objects), and the
// patch is built from the runs the same way the reference builds it.
//
// Pure ES module, no dependencies, no I/O, no clock, no caching between
// cases: every run() call interns and diffs its own input from scratch.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const NONE = -2; // byDel/byIns invalid marker (trace itself stores x+2, 0 = no path)

/** A text's lines the way makefun-diff tokenizes it: content without '\n' plus a per-line newline flag. */
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = parts[last] === '' ? last : parts.length;
  const hasNl = new Uint8Array(count);
  for (let i = 0; i < count - 1; i++) hasNl[i] = 1;
  if (count > 0) hasNl[count - 1] = parts.length > count ? 1 : 0;
  return { parts, hasNl, count };
}

/** Intern both texts' lines to integer ids: id = contentId * 2 + hasNewline, so id equality is line equality.
 * A null-prototype object is the fastest string-keyed table here (about 2x a Map on these inputs). */
function internLines(oldT, newT) {
  const table = Object.create(null);
  let next = 0;
  const idsA = new Int32Array(oldT.count);
  for (let i = 0; i < oldT.count; i++) {
    const c = oldT.parts[i];
    let id = table[c];
    if (id === undefined) {
      id = next++;
      table[c] = id;
    }
    idsA[i] = id * 2 + oldT.hasNl[i];
  }
  const idsB = new Int32Array(newT.count);
  for (let i = 0; i < newT.count; i++) {
    const c = newT.parts[i];
    let id = table[c];
    if (id === undefined) {
      id = next++;
      table[c] = id;
    }
    idsB[i] = id * 2 + newT.hasNl[i];
  }
  return { idsA, idsB };
}

/**
 * The edit-script runs of the middle slices idsA[a0 .. a0+N) into idsB[b0 .. b0+M),
 * in forward order. Mirrors makefun-diff's editRuns exactly, including its
 * tie-break (deletion when both candidates reach the same point) and its
 * no-pruning rule; the only difference is the representation.
 */
function myersMidRuns(idsA, a0, N, idsB, b0, M) {
  if (N === 0) return M === 0 ? [] : [{ kind: INSERT, count: M }];
  if (M === 0) return [{ kind: DELETE, count: N }];

  // Trace values are x+2 (0 = no path), so a fresh typed array needs no fill.
  // Uint16 halves the trace traffic; x+2 fits while N < 65530 (cases here are <= 40000 lines).
  const Arr = N < 65530 ? Uint16Array : Int32Array;
  const trace = [];
  // d = 0: the initial snake on diagonal 0.
  let v = new Arr(1);
  let x = -1;
  while (x + 1 < N && x + 1 < M && idsA[a0 + x + 1] === idsB[b0 + x + 1]) x++;
  v[0] = x + 2;
  trace.push(v);
  if (x === N - 1 && x === M - 1) return [{ kind: KEEP, count: N }];

  let vPrev = v;
  let D = -1;
  outer: for (let d = 1; d <= N + M; d++) {
    v = new Arr(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      let byDel = NONE;
      let byIns = NONE;
      const ri = k - 1 + (d - 1);
      if (ri >= 0 && ri < vPrev.length) {
        const rs = vPrev[ri];
        if (rs !== 0 && rs - 1 < N) byDel = rs - 1;
      }
      const ai = k + 1 + (d - 1);
      if (ai >= 0 && ai < vPrev.length) {
        const as = vPrev[ai];
        if (as !== 0 && as - 2 - k < M) byIns = as - 2;
      }
      if (byDel === NONE && byIns === NONE) continue;
      // Deletion wins ties, exactly as the reference does (byDeletion >= byInsertion).
      const xs = byDel >= byIns ? byDel : byIns;
      let xx = xs;
      let yy = xs - k;
      while (xx + 1 < N && yy + 1 < M && idsA[a0 + xx + 1] === idsB[b0 + yy + 1]) {
        xx++;
        yy++;
      }
      v[k + d] = xx + 2;
      if (xx + 1 >= N && yy + 1 >= M) {
        D = d;
        break outer;
      }
    }
    trace.push(v);
    vPrev = v;
  }
  if (D < 0) throw new Error('myers: the search ended without reaching both ends');

  // Backtrack from (N-1, M-1) at depth D, rebuilding the reference's path:
  // at each depth the predecessor is decided by the same comparison the
  // forward search made, so the path is the same one it found.
  const revRuns = [];
  let cx = N - 1;
  let cy = M - 1;
  let curKind = -1;
  let curCount = 0;
  const pushOp = (kind) => {
    if (kind === curKind) {
      curCount++;
    } else {
      if (curKind >= 0) revRuns.push({ kind: curKind, count: curCount });
      curKind = kind;
      curCount = 1;
    }
  };
  for (let d = D; d >= 1; d--) {
    const k = cx - cy;
    const vp = trace[d - 1];
    let byDel = NONE;
    let byIns = NONE;
    const ri = k - 1 + (d - 1);
    if (ri >= 0 && ri < vp.length) {
      const rs = vp[ri];
      if (rs !== 0 && rs - 1 < N) byDel = rs - 1;
    }
    const ai = k + 1 + (d - 1);
    if (ai >= 0 && ai < vp.length) {
      const as = vp[ai];
      if (as !== 0 && as - 2 - k < M) byIns = as - 2;
    }
    const isDel = byDel >= byIns;
    const xs = isDel ? byDel : byIns;
    while (cx > xs) {
      pushOp(KEEP);
      cx--;
      cy--;
    }
    if (isDel) {
      pushOp(DELETE);
      cx--;
    } else {
      pushOp(INSERT);
      cy--;
    }
  }
  while (cx >= 0) {
    pushOp(KEEP);
    cx--;
    cy--;
  }
  if (curKind >= 0) revRuns.push({ kind: curKind, count: curCount });
  revRuns.reverse();
  return revRuns;
}

/** One patch line: op, the line, a newline, and '%' on a line of its own when the line had none. */
function pushLine(out, op, tok, i) {
  const ch = op === KEEP ? '=' : op === DELETE ? '-' : '+';
  if (tok.hasNl[i]) out.push(`${ch}${tok.parts[i]}\n`);
  else out.push(`${ch}${tok.parts[i]}\n%\n`);
}

/** makefun-diff's patch of the runs, built the same way the reference builds it. */
function buildPatch(runs, oldT, newT, n, m) {
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine(out, KEEP, oldT, at);
      for (let i = 0; i < c.dels; i++) pushLine(out, DELETE, oldT, c.o + i);
      for (let i = 0; i < c.ins; i++) pushLine(out, INSERT, newT, c.p + i);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(out, KEEP, oldT, at);
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldT = tokenize(input.old);
  const newT = tokenize(input.new);
  const { idsA, idsB } = internLines(oldT, newT);
  const n = oldT.count;
  const m = newT.count;
  let prefix = 0;
  while (prefix < n && prefix < m && idsA[prefix] === idsB[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && idsA[n - 1 - suffix] === idsB[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...myersMidRuns(idsA, prefix, n - prefix - suffix, idsB, prefix, m - prefix - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });
  return buildPatch(runs, oldT, newT, n, m);
}
