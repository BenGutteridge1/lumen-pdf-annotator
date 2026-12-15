/**
 * Fit PDF.js's invisible selection text onto the painted glyphs.
 *
 * PDF.js lays each text run out in a substitute system font and stretches the
 * whole run to the PDF width, so word edges inside a run drift from the canvas
 * by a few pixels. The patched worker reports each character's real extent as
 * a fraction of the run; here every word (and every gap between words) gets a
 * letter-spacing that makes its substitute-font width match that extent. The
 * text, its order and every string offset stay exactly the same.
 */

export interface TextFitSegment {
  start: number;
  end: number;
  /** Fraction of the run's advance where this segment begins and ends. */
  from: number;
  to: number;
}

const WHITESPACE = /\s/;

export function textFitSegments(text: string, extents: ArrayLike<number> | undefined): TextFitSegment[] | null {
  if (!extents || text.length < 2 || extents.length !== text.length * 2) return null;
  const pieces: Array<{ start: number; end: number; space: boolean; first: number; last: number }> = [];
  for (let start = 0; start < text.length;) {
    const space = WHITESPACE.test(text[start]);
    let end = start + 1;
    while (end < text.length && WHITESPACE.test(text[end]) === space) end++;
    let first = Number.NaN;
    let last = Number.NaN;
    if (!space) {
      for (let index = start; index < end; index++) {
        const left = extents[index * 2];
        const right = extents[index * 2 + 1];
        if (!Number.isFinite(left) || !Number.isFinite(right)) continue;
        first = Number.isFinite(first) ? Math.min(first, left) : left;
        last = Number.isFinite(last) ? Math.max(last, right) : right;
      }
      // A word without measured glyphs cannot be placed; keep PDF.js layout.
      if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
    }
    pieces.push({ start, end, space, first, last });
    start = end;
  }
  if (pieces.length < 2 && pieces[0]?.space !== false) return null;
  // Contiguous boundaries: a word starts at its first glyph, a gap starts at
  // the previous word's last glyph, and the run spans exactly 0..1.
  const boundaries = [0];
  for (let index = 1; index < pieces.length; index++) {
    const piece = pieces[index];
    const value = piece.space ? pieces[index - 1].last : piece.first;
    boundaries.push(Math.min(1, Math.max(boundaries[index - 1], value)));
  }
  boundaries.push(1);
  return pieces.map((piece, index) => ({
    start: piece.start,
    end: piece.end,
    from: boundaries[index],
    to: boundaries[index + 1],
  }));
}

/** Letter-spacing (em) that makes `naturalWidth` (measured at `fontSize`) span `targetWidth`. */
export function fitLetterSpacing(naturalWidth: number, targetWidth: number, characters: number, fontSize: number): number {
  if (!(characters > 0) || !(fontSize > 0) || !Number.isFinite(naturalWidth) || !Number.isFinite(targetWidth)) return 0;
  return (targetWidth - naturalWidth) / characters / fontSize;
}

/** Text node and local offset for a character offset within an element's text. */
export function textPosition(element: Node, offset: number, preferNext: boolean): { node: Text; offset: number } | null {
  const doc = element.ownerDocument;
  if (!doc) return null;
  const walker = doc.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  let consumed = 0;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const length = node.length;
    if (offset < consumed + length || (offset === consumed + length && !preferNext)) {
      return { node, offset: offset - consumed };
    }
    consumed += length;
    last = node;
  }
  return last && offset === consumed ? { node: last, offset: last.length } : null;
}

/** Each text node's part of [start, end), in document order. */
export function textNodeSlices(element: Node, start: number, end: number): Array<{ node: Text; start: number; end: number }> {
  const doc = element.ownerDocument;
  if (!doc || end <= start) return [];
  const walker = doc.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  const slices: Array<{ node: Text; start: number; end: number }> = [];
  let consumed = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const nodeStart = consumed;
    consumed += node.length;
    if (consumed <= start) continue;
    if (nodeStart >= end) break;
    slices.push({ node, start: Math.max(start, nodeStart) - nodeStart, end: Math.min(end, consumed) - nodeStart });
  }
  return slices;
}
