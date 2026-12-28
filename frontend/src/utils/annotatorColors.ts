export interface AnnotatorPalette {
  dot: string;
  bar: string;
  bg: string;
  border: string;
  text: string;
}

const ANNOTATOR_PALETTES: AnnotatorPalette[] = [
  { dot: "#0891B2", bar: "#0891B2", bg: "#ECFEFF", border: "#67E8F9", text: "#0E7490" }, // Teal
  { dot: "#4F46E5", bar: "#4F46E5", bg: "#EEF2FF", border: "#A5B4FC", text: "#3730A3" }, // Indigo
  { dot: "#059669", bar: "#059669", bg: "#ECFDF5", border: "#6EE7B7", text: "#047857" }, // Emerald
  { dot: "#D97706", bar: "#D97706", bg: "#FFFBEB", border: "#FCD34D", text: "#92400E" }, // Amber
  { dot: "#E11D48", bar: "#E11D48", bg: "#FFF1F2", border: "#FDA4AF", text: "#9F1239" }, // Rose
  { dot: "#7C3AED", bar: "#7C3AED", bg: "#F5F3FF", border: "#C4B5FD", text: "#5B21B6" }, // Violet
  { dot: "#0284C7", bar: "#0284C7", bg: "#F0F9FF", border: "#7DD3FC", text: "#075985" }, // Sky
  { dot: "#475569", bar: "#64748B", bg: "#F1F5F9", border: "#CBD5E1", text: "#334155" }, // Slate
];

function hashUserId(userId: string): number {
  let h = 2166136261;
  for (let i = 0; i < userId.length; i += 1) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

/** Deterministic accessible palette for each annotator across chips, bars, and segment rows. */
export function getAnnotatorColor(userId: string): AnnotatorPalette {
  const idx = hashUserId(userId) % ANNOTATOR_PALETTES.length;
  return ANNOTATOR_PALETTES[idx];
}

/** Short display name (last token of Vietnamese full name or email local-part). */
export function shortDisplayName(fullName?: string | null, email?: string | null): string {
  const raw = (fullName || email?.split("@")[0] || "").trim();
  if (!raw) return "—";
  const parts = raw.split(/\s+/);
  return parts.length >= 2 ? parts[parts.length - 1] : raw;
}
