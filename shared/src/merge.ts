// A hunk-based three-way merge ("diff3") with sub-line fallback.
//
// Used by the server when a REST or MCP write arrives with an explicit
// `baseContent` against a note whose version has moved on. Line-level hunks are
// aligned independently against `base` (so even adjacent lines edited by
// different people merge without false conflicts), and when both sides modify
// the same line or paragraph, a character-level pass reconciles disjoint inline
// edits before declaring a true conflict.

export type MergeResult =
  | { status: "merged"; content: string }
  | { status: "conflict"; reason: "overlap" | "too_large" };

// Guard memory/CPU on pathological inputs; huge un-anchored rewrites fall back
// to the plain conflict path instead of allocating a giant LCS table.
const MAX_LCS_CELLS = 4_000_000;

interface Hunk {
  baseStart: number;
  baseEnd: number;
  items: string[];
}

function equalSeq(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// For each element of `base`, the index in `other` the longest common
// subsequence matches it to, or -1 when `other` changed or deleted it.
// Common prefixes and suffixes are matched first so the LCS table stays
// proportional to the edited window rather than the whole document.
function matchMap(base: string[], other: string[]): Int32Array | null {
  const map = new Int32Array(base.length).fill(-1);
  let start = 0;
  while (
    start < base.length &&
    start < other.length &&
    base[start] === other[start]
  ) {
    start += 1;
  }
  let endBase = base.length;
  let endOther = other.length;
  while (
    endBase > start &&
    endOther > start &&
    base[endBase - 1] === other[endOther - 1]
  ) {
    endBase -= 1;
    endOther -= 1;
  }
  for (let i = 0; i < start; i += 1) map[i] = i;
  for (let i = endBase, j = endOther; i < base.length; i += 1, j += 1) {
    map[i] = j;
  }

  const n = endBase - start;
  const m = endOther - start;
  if (n === 0 || m === 0) return map;
  if (n * m > MAX_LCS_CELLS) return null;

  const width = m + 1;
  const dp = new Int32Array((n + 1) * (m + 1));
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      dp[i * width + j] =
        base[start + i - 1] === other[start + j - 1]
          ? dp[(i - 1) * width + (j - 1)] + 1
          : Math.max(dp[(i - 1) * width + j], dp[i * width + (j - 1)]);
    }
  }
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (base[start + i - 1] === other[start + j - 1]) {
      map[start + i - 1] = start + j - 1;
      i -= 1;
      j -= 1;
    } else if (dp[(i - 1) * width + j] >= dp[i * width + (j - 1)]) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return map;
}

// Convert a base->other match map into minimal sorted edit hunks on `base`.
function extractHunks(
  base: string[],
  other: string[],
  map: Int32Array,
): Hunk[] {
  const hunks: Hunk[] = [];
  let prevB = -1;
  let prevO = -1;
  for (let i = 0; i <= base.length; i += 1) {
    const matched = i < base.length ? map[i]! : other.length;
    if (i < base.length && matched < 0) continue;
    const baseStart = prevB + 1;
    const baseEnd = i;
    const otherStart = prevO + 1;
    const otherEnd = matched;
    if (baseStart < baseEnd || otherStart < otherEnd) {
      hunks.push({
        baseStart,
        baseEnd,
        items: other.slice(otherStart, otherEnd),
      });
    }
    prevB = i;
    prevO = matched;
  }
  return hunks;
}

function hunksOverlap(a: Hunk, b: Hunk): boolean {
  const aIns = a.baseStart === a.baseEnd;
  const bIns = b.baseStart === b.baseEnd;
  if (aIns && bIns) return a.baseStart === b.baseStart;
  if (aIns) return a.baseStart > b.baseStart && a.baseStart < b.baseEnd;
  if (bIns) return b.baseStart > a.baseStart && b.baseStart < a.baseEnd;
  return a.baseStart < b.baseEnd && b.baseStart < a.baseEnd;
}

// Reconstruct one side's sequence over [start, end) by applying its hunks.
function applyHunksToSlice(
  base: string[],
  start: number,
  end: number,
  hunks: Hunk[],
): string[] {
  const out: string[] = [];
  let cursor = start;
  for (const hunk of hunks) {
    if (hunk.baseStart > cursor) {
      out.push(...base.slice(cursor, hunk.baseStart));
    }
    out.push(...hunk.items);
    cursor = hunk.baseEnd;
  }
  if (cursor < end) out.push(...base.slice(cursor, end));
  return out;
}

// Generic hunk-based 3-way merge over a sequence of units (lines or chars).
// When `onOverlap` is provided (line level), overlapping regions get a chance
// to merge at finer granularity before being rejected as conflicts.
function mergeSeq(
  base: string[],
  mine: string[],
  theirs: string[],
  onOverlap?: (
    bSlice: string[],
    mSlice: string[],
    tSlice: string[],
  ) =>
    | { status: "merged"; items: string[] }
    | { status: "conflict"; reason: "overlap" | "too_large" },
):
  | { status: "merged"; items: string[] }
  | { status: "conflict"; reason: "overlap" | "too_large" } {
  const mm = matchMap(base, mine);
  const mt = matchMap(base, theirs);
  if (!mm || !mt) return { status: "conflict", reason: "too_large" };

  const mHunks = extractHunks(base, mine, mm);
  const tHunks = extractHunks(base, theirs, mt);

  const out: string[] = [];
  let cursor = 0;
  let mi = 0;
  let ti = 0;

  while (mi < mHunks.length || ti < tHunks.length) {
    const mh = mHunks[mi];
    const th = tHunks[ti];

    if (!th || (mh && !hunksOverlap(mh, th) && mh.baseEnd <= th.baseStart)) {
      const chosen = mh!;
      if (chosen.baseStart > cursor) {
        out.push(...base.slice(cursor, chosen.baseStart));
      }
      out.push(...chosen.items);
      cursor = chosen.baseEnd;
      mi += 1;
      continue;
    }

    if (!mh || (!hunksOverlap(mh, th) && th.baseEnd <= mh.baseStart)) {
      const chosen = th;
      if (chosen.baseStart > cursor) {
        out.push(...base.slice(cursor, chosen.baseStart));
      }
      out.push(...chosen.items);
      cursor = chosen.baseEnd;
      ti += 1;
      continue;
    }

    // Collect the maximal overlapping cluster from both sides.
    let clusterStart = Math.min(mh.baseStart, th.baseStart);
    let clusterEnd = Math.max(mh.baseEnd, th.baseEnd);
    const mCluster: Hunk[] = [mh];
    const tCluster: Hunk[] = [th];
    mi += 1;
    ti += 1;

    let expanded = true;
    while (expanded) {
      expanded = false;
      const nextM = mHunks[mi];
      if (
        nextM &&
        (nextM.baseStart < clusterEnd ||
          (nextM.baseStart === nextM.baseEnd &&
            nextM.baseStart === clusterEnd &&
            tCluster.some(
              (h) => h.baseStart === h.baseEnd && h.baseStart === clusterEnd,
            )))
      ) {
        mCluster.push(nextM);
        clusterStart = Math.min(clusterStart, nextM.baseStart);
        clusterEnd = Math.max(clusterEnd, nextM.baseEnd);
        mi += 1;
        expanded = true;
      }
      const nextT = tHunks[ti];
      if (
        nextT &&
        (nextT.baseStart < clusterEnd ||
          (nextT.baseStart === nextT.baseEnd &&
            nextT.baseStart === clusterEnd &&
            mCluster.some(
              (h) => h.baseStart === h.baseEnd && h.baseStart === clusterEnd,
            )))
      ) {
        tCluster.push(nextT);
        clusterStart = Math.min(clusterStart, nextT.baseStart);
        clusterEnd = Math.max(clusterEnd, nextT.baseEnd);
        ti += 1;
        expanded = true;
      }
    }

    if (clusterStart > cursor) {
      out.push(...base.slice(cursor, clusterStart));
    }

    const bSlice = base.slice(clusterStart, clusterEnd);
    const mSlice = applyHunksToSlice(base, clusterStart, clusterEnd, mCluster);
    const tSlice = applyHunksToSlice(base, clusterStart, clusterEnd, tCluster);

    if (equalSeq(mSlice, tSlice)) {
      out.push(...mSlice);
    } else if (onOverlap) {
      const sub = onOverlap(bSlice, mSlice, tSlice);
      if (sub.status === "conflict") return sub;
      out.push(...sub.items);
    } else {
      return { status: "conflict", reason: "overlap" };
    }
    cursor = clusterEnd;
  }

  if (cursor < base.length) {
    out.push(...base.slice(cursor));
  }
  return { status: "merged", items: out };
}

function mergeChars(base: string, mine: string, theirs: string): MergeResult {
  if (base === theirs) return { status: "merged", content: mine };
  if (base === mine) return { status: "merged", content: theirs };
  if (mine === theirs) return { status: "merged", content: mine };
  if (base.length === 0) {
    // Both sides inserted different text into an empty region at the same spot.
    return { status: "conflict", reason: "overlap" };
  }
  const result = mergeSeq(
    Array.from(base),
    Array.from(mine),
    Array.from(theirs),
  );
  if (result.status === "conflict") return result;
  return { status: "merged", content: result.items.join("") };
}

// Combine mine and theirs against the base they both descend from.
// Non-overlapping line hunks (including adjacent lines) merge directly; when
// both sides edit the same line or paragraph, a character-level pass merges
// disjoint inline changes and only truly overlapping edits report a conflict.
export function merge3(
  base: string,
  mine: string,
  theirs: string,
): MergeResult {
  if (base === theirs) return { status: "merged", content: mine };
  if (base === mine) return { status: "merged", content: theirs };
  if (mine === theirs) return { status: "merged", content: mine };

  const result = mergeSeq(
    base.split("\n"),
    mine.split("\n"),
    theirs.split("\n"),
    (bSlice, mSlice, tSlice) => {
      if (bSlice.length === 0) {
        // Two different insertions at the exact same line boundary.
        return { status: "conflict", reason: "overlap" };
      }
      const sub = mergeChars(
        bSlice.join("\n"),
        mSlice.join("\n"),
        tSlice.join("\n"),
      );
      if (sub.status === "conflict") return sub;
      return { status: "merged", items: sub.content.split("\n") };
    },
  );
  if (result.status === "conflict") return result;
  return { status: "merged", content: result.items.join("\n") };
}
