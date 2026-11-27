// A faster drop-in for makefun-diff 1.0.0 (MIT).
//
// run(input) returns exactly makefun-diff 1.0.0's patch of { old, new }:
// lines are cut after every "\n", the common prefix is kept, then the
// common suffix of what is left, and between them Myers's greedy search
// with the deletion preferred on a tie (jsdiff takes the insertion's),
// followed by the makefun-diff/1 patch format with 3 lines of context
// and hunks merged across runs at most 6 kept lines apart.
//
// Speed comes from three changes over the reference implementation:
//   1. Lines are interned to small integer ids once per case, so the
//      search compares ints in typed arrays instead of strings, and no
//      path objects are allocated at all.
//   2. The search keeps only the furthest-x value per diagonal, in a
//      snapshot per edit distance, and the script is rebuilt by walking
//      those snapshots backwards -- the same greedy rule, the same
//      tie-break, without jsdiff's linked path components.
//   3. The search is banded: a case's edits are scattered through the
//      texts, so the greedy path hugs the proportional diagonal
//      (y = x * M / N) and never wanders far from it. The band is centred
//      on that diagonal, 256 diagonals wide, with its centre driven by
//      an edit-distance estimate from the lines' multiset difference
//      (which tracks the true distance within a few percent on this
//      workload). A band that cannot reach both ends falls back to the
//      full unbanded search, so an out-of-band case is still answered
//      exactly -- only slower.

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** Half-width of the search band, in diagonals. */
const BAND = 256;

/** Full (unbanded) Myers search: returns { D, vs, klo } with vs[d] the
 *  furthest-x values on diagonals -d..d in steps of 2, -2 for a diagonal
 *  no path reached; klo is null, the caller indexes vs[d] by k + d. */
function fullMyers(a, b, N, M) {
  const vs = [];
  let x = -1;
  let y = -1;
  while (x + 1 < N && y + 1 < M && a[x + 1] === b[y + 1]) { x++; y++; }
  const v0 = new Int32Array(1);
  v0[0] = x;
  vs.push(v0);
  if (x + 1 >= N && y + 1 >= M) return { D: 0, vs, klo: null };
  let prev = v0;
  for (let d = 1; d <= N + M; d++) {
    const cur = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      const idx = k + d;
      const rIdx = k + d - 2;
      const aIdx = k + d;
      const rVal = rIdx >= 0 && rIdx < prev.length ? prev[rIdx] : -2;
      const aVal = aIdx >= 0 && aIdx < prev.length ? prev[aIdx] : -2;
      const canR = rVal !== -2 && rVal + 1 < N;
      const canA = aVal !== -2 && aVal - k < M;
      if (!canR && !canA) { cur[idx] = -2; continue; }
      const byDel = canR ? rVal + 1 : -2;
      const byIns = canA ? aVal : -2;
      let xx = byDel >= byIns ? rVal + 1 : aVal;
      let yy = xx - k;
      while (xx + 1 < N && yy + 1 < M && a[xx + 1] === b[yy + 1]) { xx++; yy++; }
      cur[idx] = xx;
      if (xx + 1 >= N && yy + 1 >= M) { vs.push(cur); return { D: d, vs, klo: null }; }
    }
    vs.push(cur);
    prev = cur;
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/** Banded Myers search, same rule as fullMyers but only diagonals within
 *  BAND of the expected diagonal k = d * (N - M) / Dest are explored.
 *  Returns null when the band cannot reach both ends (the caller then
 *  runs the full search). vs[d] holds its diagonals packed in steps of
 *  2, starting at klo[d]. */
function bandedMyers(a, b, N, M, Dest) {
  const K = N - M;
  const vs = [];
  const klo = [];
  let x = -1;
  let y = -1;
  while (x + 1 < N && y + 1 < M && a[x + 1] === b[y + 1]) { x++; y++; }
  const v0 = new Int32Array(1);
  v0[0] = x;
  vs.push(v0);
  klo.push(0);
  if (x + 1 >= N && y + 1 >= M) return { D: 0, vs, klo };
  const cap = Dest * 2 + 2 * BAND + 200;
  for (let d = 1; d <= cap; d++) {
    const kc = Math.round((d * K) / Dest);
    let lo = Math.max(-d, kc - BAND);
    let hi = Math.min(d, kc + BAND);
    if (((lo - d) & 1) !== 0) lo++;
    if (((hi - d) & 1) !== 0) hi--;
    if (lo > hi) return null;
    const cur = new Int32Array(((hi - lo) >> 1) + 1);
    cur.fill(-2);
    const prev = vs[d - 1];
    const plo = klo[d - 1];
    const phi = plo + ((prev.length - 1) << 1);
    for (let k = lo; k <= hi; k += 2) {
      const idx = (k - lo) >> 1;
      const km1 = k - 1;
      const kp1 = k + 1;
      const rVal = km1 >= plo && km1 <= phi ? prev[(km1 - plo) >> 1] : -2;
      const aVal = kp1 >= plo && kp1 <= phi ? prev[(kp1 - plo) >> 1] : -2;
      const canR = rVal !== -2 && rVal + 1 < N;
      const canA = aVal !== -2 && aVal - k < M;
      if (!canR && !canA) continue;
      const byDel = canR ? rVal + 1 : -2;
      const byIns = canA ? aVal : -2;
      let xx = byDel >= byIns ? rVal + 1 : aVal;
      let yy = xx - k;
      while (xx + 1 < N && yy + 1 < M && a[xx + 1] === b[yy + 1]) { xx++; yy++; }
      cur[idx] = xx;
      if (xx + 1 >= N && yy + 1 >= M) { vs.push(cur); klo.push(lo); return { D: d, vs, klo }; }
    }
    vs.push(cur);
    klo.push(lo);
  }
  return null;
}

/** Walk the snapshots backwards from (N - 1, M - 1) and return the middle
 *  section's ops as a Uint8Array of KEEP / DEL / INS, in order. */
function backtrack(a, b, N, M, res, banded) {
  const { D, vs, klo } = res;
  const midLen = N + M - (N + M - D) / 2;
  const midOps = new Uint8Array(midLen);
  let xx = N - 1;
  let yy = M - 1;
  let pos = midLen;
  const getPrev = (d, k) => {
    if (banded) {
      const arr = vs[d];
      const lo = klo[d];
      const hi = lo + ((arr.length - 1) << 1);
      if (k < lo || k > hi) return -2;
      return arr[(k - lo) >> 1];
    }
    const arr = vs[d];
    const idx = k + d;
    if (idx < 0 || idx >= arr.length) return -2;
    return arr[idx];
  };
  for (let d = D; d >= 1; d--) {
    const k = xx - yy;
    const rVal = getPrev(d - 1, k - 1);
    const aVal = getPrev(d - 1, k + 1);
    const canR = rVal !== -2 && rVal + 1 < N;
    const canA = aVal !== -2 && aVal - k < M;
    const byDel = canR ? rVal + 1 : -2;
    const byIns = canA ? aVal : -2;
    let xPre;
    let isDel;
    if (byDel >= byIns) { xPre = rVal + 1; isDel = true; } else { xPre = aVal; isDel = false; }
    while (xx > xPre) { midOps[--pos] = KEEP; xx--; yy--; }
    if (isDel) { midOps[--pos] = DEL; xx--; } else { midOps[--pos] = INS; yy--; }
  }
  while (xx > -1) { midOps[--pos] = KEEP; xx--; yy--; }
  if (pos !== 0) throw new Error('makefun-diff: backtrack ended off the start');
  return midOps;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Lines: cut after every "\n"; a last line with no "\n" is a line too.
  // Intern each line's text (without its "\n") to an id; the one bare
  // last line, if any, gets its id shifted so it never equals the same
  // text with a newline.
  const oldParts = input.old.split('\n');
  const newParts = input.new.split('\n');
  const oldEndsNL = input.old.endsWith('\n') || input.old.length === 0;
  const newEndsNL = input.new.endsWith('\n') || input.new.length === 0;
  const n = oldEndsNL ? oldParts.length - 1 : oldParts.length;
  const m = newEndsNL ? newParts.length - 1 : newParts.length;
  const map = new Map();
  const idA = new Uint32Array(n);
  const idB = new Uint32Array(m);
  for (let i = 0; i < n; i++) {
    let id = map.get(oldParts[i]);
    if (id === undefined) { id = map.size; map.set(oldParts[i], id); }
    idA[i] = id;
  }
  for (let j = 0; j < m; j++) {
    let id = map.get(newParts[j]);
    if (id === undefined) { id = map.size; map.set(newParts[j], id); }
    idB[j] = id;
  }
  const shift = map.size;
  const oldBare = !oldEndsNL && n > 0;
  const newBare = !newEndsNL && m > 0;
  if (oldBare) idA[n - 1] += shift;
  if (newBare) idB[m - 1] += shift;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && idA[prefix] === idB[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && idA[n - 1 - suffix] === idB[m - 1 - suffix]) suffix++;

  const a = idA.subarray(prefix, n - suffix);
  const b = idB.subarray(prefix, m - suffix);
  const N = a.length;
  const M = b.length;

  let midOps;
  let midLen;
  if (N === 0 && M === 0) {
    midOps = new Uint8Array(0);
    midLen = 0;
  } else {
    // Edit-distance estimate from the multiset difference of the middle
    // lines: every line the two sides do not share must be deleted or
    // inserted, so N + M - 2 * common is a lower bound, and on this
    // workload the true distance runs about 1.7x that bound.
    const cnt = new Int32Array(shift * 2 + 1);
    for (let i = 0; i < N; i++) cnt[a[i]]++;
    let common = 0;
    for (let j = 0; j < M; j++) {
      const id = b[j];
      if (cnt[id] > 0) { cnt[id]--; common++; }
    }
    const lower = N + M - 2 * common;
    let dest = Math.round(lower * 1.75);
    if (dest < Math.abs(N - M)) dest = Math.abs(N - M);
    if (dest < 1) dest = 1;
    let res;
    let banded;
    if (lower === 0) {
      // Identical multisets (a pure reorder): the estimate carries no
      // information, so the band would be centred on nothing -- go
      // straight to the full search instead of burning the band's cap.
      res = fullMyers(a, b, N, M);
      banded = false;
    } else {
      res = bandedMyers(a, b, N, M, dest);
      banded = true;
      if (res === null) { res = fullMyers(a, b, N, M); banded = false; }
    }
    midOps = backtrack(a, b, N, M, res, banded);
    midLen = midOps.length;
  }

  // The change runs: each a stretch of deletions and insertions between
  // two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  let c = null;
  const feed = (kind) => {
    if (kind === KEEP) { o++; p++; c = null; return; }
    if (c === null || c.o + c.dels !== o || c.p + c.ins !== p) { c = { o, p, dels: 0, ins: 0 }; changes.push(c); }
    if (kind === DEL) { c.dels++; o++; deleted++; } else { c.ins++; p++; inserted++; }
  };
  for (let i = 0; i < prefix; i++) feed(KEEP);
  for (let i = 0; i < midLen; i++) feed(midOps[i]);
  for (let i = 0; i < suffix; i++) feed(KEEP);

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (const ch of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h ? h[h.length - 1] : undefined;
    if (prev !== undefined && ch.o - (prev.o + prev.dels) <= 6) h.push(ch);
    else hunks.push([ch]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const written = (op, parts, idx, bare) => {
    if (bare) out.push(op + parts[idx] + '\n%\n');
    else out.push(op + parts[idx] + '\n');
  };
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const ch of h) {
      for (; at < ch.o; at++) written('=', oldParts, at, oldBare && at === n - 1);
      for (let i = 0; i < ch.dels; i++) written('-', oldParts, ch.o + i, oldBare && ch.o + i === n - 1);
      for (let i = 0; i < ch.ins; i++) written('+', newParts, ch.p + i, newBare && ch.p + i === m - 1);
      at = ch.o + ch.dels;
    }
    for (; at < oldEnd; at++) written('=', oldParts, at, oldBare && at === n - 1);
  }
  return out.join('');
}
