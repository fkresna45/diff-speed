// Fast drop-in for makefun-diff 1.0.0 — v2.
//
// Same output as makefun-diff 1.0.0 for every input (same line rule, same
// Myers greedy search with deletion preferred on ties, no edge pruning,
// same patch format). v2 keeps v1's algorithm and representation, but the
// hot paths are rewritten:
//   - the Myers inner loop iterates over trace-array indices instead of
//     diagonals (no per-cell diagonal arithmetic, no dead bounds checks:
//     a stored furthest-x is always < N, its y always < M);
//   - one trace load per cell: the insertion source of cell i is the
//     deletion source of cell i+2, so it is carried forward;
//   - lines are interned through a Map (faster than a null-prototype
//     object on the practice set);
//   - the trace is Uint16Array (half the traffic of Int32Array), with an
//     Int32Array fallback for any input with N >= 65530 (the sealed
//     generator caps a case at 40,000 lines, so the fallback never fires
//     here, but the entry stays correct for any input);
//   - the forward loop carries no "no path" test: every diagonal at every
//     depth always holds a path (the d=0 snake always reaches some x, and
//     each diagonal at depth d has a predecessor diagonal at depth d-1
//     with a path), so the NONE guards and the skip branch are gone.
//     The backtrack keeps its guards: it reads arbitrary trace cells and
//     is not hot (O(D)).
//
// Pure ES module, no dependencies, no I/O, no clock, no caching between
// cases: every run() call interns and diffs its own input from scratch.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const NONE = -2; // no path on a diagonal (backtrack only); every real furthest-x is >= -1

/** A text's lines the way makefun-diff tokenizes it: content without '\n' plus a per-line newline flag. */
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = parts[last] === '' ? last : parts.length;
  const hasNl = new Uint8Array(count);
  hasNl.fill(1, 0, count - 1);
  if (count > 0) hasNl[count - 1] = parts.length > count ? 1 : 0;
  return { parts, hasNl, count };
}

/** Intern both texts' lines to integer ids: id = contentId * 2 + hasNewline, so id equality is line equality.
 * A Map keyed by the line string: measured slightly faster than a
 * null-prototype object on the practice set (Map.get uses the string's
 * cached hash). */
function internLines(oldT, newT) {
  const table = new Map();
  let next = 0;
  const idsA = new Int32Array(oldT.count);
  for (let i = 0; i < oldT.count; i++) {
    const c = oldT.parts[i];
    let id = table.get(c);
    if (id === undefined) {
      id = next++;
      table.set(c, id);
    }
    idsA[i] = id * 2 + oldT.hasNl[i];
  }
  const idsB = new Int32Array(newT.count);
  for (let i = 0; i < newT.count; i++) {
    const c = newT.parts[i];
    let id = table.get(c);
    if (id === undefined) {
      id = next++;
      table.set(c, id);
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
 *
 * Indexing: at depth d the trace array has length 2d+1 and cell i (even,
 * 0..2d) is diagonal k = i-d. Its two predecessors at depth d-1 live at
 * vPrev[i-2] (deletion, diagonal k-1) and vPrev[i] (insertion, diagonal
 * k+1); vPrev has length 2d-1, so the deletion read is in range for i>=2
 * and the insertion read for i<=2d-2. A stored value is x+2, or 0 for no
 * path; a stored x is always <= N-1 and its y always <= M-1, so the
 * "< N" / "< M" guards v1 carried are dead and gone.
 */
function myersMidRuns(idsA, a0, N, idsB, b0, M) {
  if (N === 0) return M === 0 ? [] : [{ kind: INSERT, count: M }];
  if (M === 0) return [{ kind: DELETE, count: N }];

  // Trace entries are x+2 (0 = no path). Uint16Array while x+2 fits
  // (N < 65530; the sealed generator caps a case at 40,000 lines),
  // Int32Array as the guard for any larger input.
  const TraceArr = N < 65530 ? Uint16Array : Int32Array;
  const trace = [];
  // d = 0: the initial snake on diagonal 0.
  let v = new TraceArr(1);
  let x = -1;
  while (x + 1 < N && x + 1 < M && idsA[a0 + x + 1] === idsB[b0 + x + 1]) x++;
  v[0] = x + 2;
  trace.push(v);
  if (x === N - 1 && x === M - 1) return [{ kind: KEEP, count: N }];

  let vPrev = v;
  let D = -1;
  const aEnd = a0 + N;
  const bEnd = b0 + M;
  // One vPrev load per cell: the insertion source of cell i is the
  // deletion source of cell i+2, so it is carried forward in sPrev.
  // q follows from p: q = p + (b0-a0) + d - i, via base = b0-a0+d.
  outer: for (let d = 1; d <= N + M; d++) {
    v = new TraceArr(2 * d + 1);
    const base = b0 - a0 + d;
    // i = 0: only the insertion predecessor (vPrev[0]) exists; it always
    // holds a path (every diagonal at every depth has one: the d=0 snake
    // always reaches some x, and each diagonal at depth d has a predecessor
    // diagonal at depth d-1 with a path), so no zero guard is needed.
    let sPrev = vPrev[0];
    {
      const xs = sPrev - 2;
      let p = a0 + xs + 1;
      let q = p + base;
      while (p < aEnd && q < bEnd && idsA[p] === idsB[q]) { p++; q++; }
      v[0] = p - a0 + 1;
      if (p >= aEnd && q >= bEnd) { D = d; break outer; }
    }
    // Interior cells i = 2, 4, ..., 2d-2: both predecessors in range.
    for (let i = 2; i <= 2 * d - 2; i += 2) {
      const s = vPrev[i];
      // Both predecessors always hold a path, so byDel/byIns are real
      // furthest-x values (>= -1); the max is the cell's start.
      const byDel = sPrev - 1;
      const byIns = s - 2;
      const xs = byDel > byIns ? byDel : byIns;
      let p = a0 + xs + 1;
      let q = p + base - i;
      while (p < aEnd && q < bEnd && idsA[p] === idsB[q]) { p++; q++; }
      v[i] = p - a0 + 1;
      sPrev = s;
      if (p >= aEnd && q >= bEnd) { D = d; break outer; }
    }
    // i = 2d: only the deletion predecessor (vPrev[2d-2], in sPrev) exists.
    {
      const xs = sPrev - 1;
      let p = a0 + xs + 1;
      let q = p + base - 2 * d;
      while (p < aEnd && q < bEnd && idsA[p] === idsB[q]) { p++; q++; }
      v[2 * d] = p - a0 + 1;
      if (p >= aEnd && q >= bEnd) { D = d; break outer; }
    }
    trace.push(v);
    vPrev = v;
  }
  if (D < 0) throw new Error('myers: the search ended without reaching both ends');

  // Backtrack from (N-1, M-1) at depth D, rebuilding the reference's path:
  // at each depth the predecessor is decided by the same comparison the
  // forward search made, so the path is the same one it found.
  // In trace[d-1] (length 2d-1) the current diagonal k = cx-cy sits at
  // index i = k + (d-1); its predecessors are at i-1 (deletion) and i+1
  // (insertion).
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
    const vp = trace[d - 1];
    const i = cx - cy + (d - 1);
    const rs = i - 1 >= 0 ? vp[i - 1] : 0;
    const as = i + 1 < vp.length ? vp[i + 1] : 0;
    const byDel = rs === 0 ? NONE : rs - 1;
    const byIns = as === 0 ? NONE : as - 2;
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
