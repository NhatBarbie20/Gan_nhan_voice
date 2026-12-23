export type DiffOp = "equal" | "insert" | "replace" | "delete";

export interface WordDiffToken {
  op: DiffOp;
  original?: string;
  edited?: string;
}

export interface WordDiffResult {
  tokens: WordDiffToken[];
  added: number;
  replaced: number;
  deleted: number;
  hasChanges: boolean;
  werPct: number;
}

export function normalizeCompareWord(word: string): string {
  return word.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function charOverlapRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  const counts = new Map<string, number>();
  for (const ch of a) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let shared = 0;
  for (const ch of b) {
    const c = counts.get(ch) ?? 0;
    if (c > 0) {
      shared += 1;
      counts.set(ch, c - 1);
    }
  }
  return (2 * shared) / (a.length + b.length);
}

/**
 * Word-level Levenshtein alignment between immutable ASR text and edited draft.
 * Ignores case and punctuation (matching v3 ASR evaluation rules) while preserving
 * Vietnamese diacritics and tone marks.
 */
export function diffTranscriptWords(originalText: string, editedText: string): WordDiffResult {
  const origWords = originalText.trim() ? originalText.trim().split(/\s+/) : [];
  const editedWords = editedText.trim() ? editedText.trim().split(/\s+/) : [];
  const m = origWords.length;
  const n = editedWords.length;

  if (m === 0 && n === 0) {
    return { tokens: [], added: 0, replaced: 0, deleted: 0, hasChanges: false, werPct: 0 };
  }

  const normOrig = origWords.map(normalizeCompareWord);
  const normEdit = editedWords.map(normalizeCompareWord);

  // dp[i][j] holds minimum weighted edit cost aligning orig[:i] with edit[:j]
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  const bt: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  // 0 = diag (equal/replace), 1 = up (delete), 2 = left (insert)

  for (let i = 1; i <= m; i++) {
    dp[i][0] = i;
    bt[i][0] = 1;
  }
  for (let j = 1; j <= n; j++) {
    dp[0][j] = j;
    bt[0][j] = 2;
  }

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const isEqual = normOrig[i - 1] === normEdit[j - 1];
      const diagCost =
        dp[i - 1][j - 1] +
        (isEqual ? 0 : 1.0 - 0.1 * charOverlapRatio(normOrig[i - 1], normEdit[j - 1]));
      const delCost = dp[i - 1][j] + 1;
      const insCost = dp[i][j - 1] + 1;

      if (diagCost <= delCost && diagCost <= insCost) {
        dp[i][j] = diagCost;
        bt[i][j] = 0;
      } else if (delCost <= insCost) {
        dp[i][j] = delCost;
        bt[i][j] = 1;
      } else {
        dp[i][j] = insCost;
        bt[i][j] = 2;
      }
    }
  }

  const tokens: WordDiffToken[] = [];
  let i = m;
  let j = n;
  let added = 0;
  let replaced = 0;
  let deleted = 0;

  while (i > 0 || j > 0) {
    const move = bt[i][j];
    if (i > 0 && j > 0 && move === 0) {
      if (normOrig[i - 1] === normEdit[j - 1]) {
        tokens.push({ op: "equal", original: origWords[i - 1], edited: editedWords[j - 1] });
      } else {
        tokens.push({ op: "replace", original: origWords[i - 1], edited: editedWords[j - 1] });
        replaced += 1;
      }
      i -= 1;
      j -= 1;
    } else if (i > 0 && (j === 0 || move === 1)) {
      tokens.push({ op: "delete", original: origWords[i - 1] });
      deleted += 1;
      i -= 1;
    } else {
      tokens.push({ op: "insert", edited: editedWords[j - 1] });
      added += 1;
      j -= 1;
    }
  }

  tokens.reverse();
  const hasChanges = added > 0 || replaced > 0 || deleted > 0;
  const werPct =
    m > 0
      ? Math.round(((added + replaced + deleted) / m) * 100)
      : n > 0
        ? 100
        : 0;

  return { tokens, added, replaced, deleted, hasChanges, werPct };
}
