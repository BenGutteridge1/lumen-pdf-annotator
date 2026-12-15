import { transformSync } from "esbuild";

export const PDFJS_VERSION = "4.10.38";
export const MAX_FONT_RECOVERIES = 4096;

/** Retain only otherwise missing mappings, using the already validated render map. */
export function lumenFontTextRecoveries(mapping, names, toUnicode, hasGlyph, getUnicodeNames) {
  if (!Array.isArray(names)) return undefined;
  let recovered;
  let count = 0;
  let unicodeNames;
  for (const code in mapping) {
    const charCode = Number(code);
    const gid = mapping[code];
    const existing = toUnicode.get(charCode);
    if (existing !== undefined && existing !== "" && existing !== "\u0000") continue;
    if (!Number.isInteger(charCode) || charCode < 0 || charCode > 0xffffffff
      || !Number.isInteger(gid) || gid <= 0 || gid >= names.length || !hasGlyph(gid)) continue;
    const name = names[gid];
    // No font-family assumptions, suffix guesses, synthetic uni names, or .notdef.
    if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)) continue;
    const components = name.split("_");
    if (components.length > 8) continue;
    unicodeNames ||= getUnicodeNames();
    let text = "";
    for (const component of components) {
      const point = Object.prototype.hasOwnProperty.call(unicodeNames, component) ? unicodeNames[component] : undefined;
      // Reject controls, separators, private-use, surrogates and replacement chars.
      if (!Number.isInteger(point) || point < 0x21 || point > 0x10ffff
        || (point >= 0x7f && point <= 0x9f) || (point >= 0xd800 && point <= 0xf8ff)
        || point === 0xfffd || (point >= 0xf0000 && point <= 0xffffd)
        || (point >= 0x100000 && point <= 0x10fffd)) { text = ""; break; }
      const character = String.fromCodePoint(point);
      if (/[\p{C}\p{Z}]/u.test(character)) { text = ""; break; }
      text += character;
    }
    if (!text) continue;
    // A hostile font cannot retain an unbounded additional cache.
    if (++count > 4096) return undefined;
    recovered ||= Object.create(null);
    recovered[charCode] = text;
  }
  return recovered;
}

/** Record a pushed text fragment's horizontal glyph extent (text-space units), or NaN for an inserted space. */
export function lumenGlyphMark(chunk, start, end) {
  (chunk.lumenGlyphX ||= []).push(start, end);
}

/**
 * Per-character extents as fractions of the item's advance, in output string
 * order. Text, widths and offsets are unchanged; the main thread only uses the
 * extents to fit its invisible selection layer onto the painted glyphs. Any
 * mismatch (vertical, RTL/bidi reordering, normalisation drift) omits them.
 */
export function lumenGlyphExtents(chunk, output, normalize) {
  const marks = chunk.lumenGlyphX;
  const parts = chunk.str;
  const width = chunk.width;
  if (!marks || chunk.vertical || output.dir !== "ltr" || marks.length !== parts.length * 2
    || !(width > 0) || !Number.isFinite(width) || output.str.length > 65536) return undefined;
  const extents = new Float32Array(output.str.length * 2);
  let text = "";
  for (let index = 0; index < parts.length; index++) {
    const part = normalize ? normalize(parts[index]) : parts[index];
    const start = marks[index * 2];
    const end = marks[index * 2 + 1];
    const measured = Number.isFinite(start) && Number.isFinite(end);
    for (let character = 0; character < part.length; character++) {
      const offset = text.length + character;
      if (offset >= output.str.length) return undefined;
      extents[offset * 2] = measured ? (start + (end - start) * character / part.length) / width : NaN;
      extents[offset * 2 + 1] = measured ? (start + (end - start) * (character + 1) / part.length) / width : NaN;
    }
    text += part;
  }
  return text === output.str ? extents : undefined;
}

function replaceExactlyOnce(source, before, after, label) {
  if (source.split(before).length !== 2) {
    throw new Error(`PDF.js ${PDFJS_VERSION}: unexpected ${label} layout; review the worker patch before updating PDF.js`);
  }
  return source.replace(before, after);
}

export function portablePromises(source, filename) {
  const helper = "function lumenPromiseWithResolvers(){let resolve,reject;const promise=new Promise((accept,decline)=>{resolve=accept;reject=decline});return{promise,resolve,reject}}\n";
  const result = source.replaceAll("Promise.withResolvers()", "lumenPromiseWithResolvers()");
  if (result.includes("Promise.withResolvers(")) throw new Error(`Unexpected promise capability call in ${filename}`);
  return helper + result;
}

export function patchPdfWorker(source, version) {
  if (version !== PDFJS_VERSION || !source.includes(`const pdfjsVersion = "${PDFJS_VERSION}";`)) {
    throw new Error(`Font text repair requires pinned PDF.js ${PDFJS_VERSION}; review the patch before upgrading`);
  }
  const license = source.match(/^\/\*\*[\s\S]*?@licend[\s\S]*?\*\//)?.[0];
  if (!license) throw new Error("Missing PDF.js worker license notice");
  source = source.replace(license, license.replace("/**", "/*!"));
  // Upstream tolerates malformed post names for rendering. Recovery has a
  // stricter, separate bounds check; do not change its parser or glyph array.
  source = replaceExactlyOnce(source,
    '      const length = post.length,\n        end = start + length;\n      const version = font.getInt32();',
    '      const length = post.length,\n        end = start + length;\n      let lumenPostBoundsValid = Number.isSafeInteger(length) && length >= 32 && start >= 0 && end <= font.end;\n      const version = font.getInt32();', 'post table bounds');
  source = replaceExactlyOnce(source,
    '        case 0x00020000:\n          const numGlyphs = font.getUint16();',
    '        case 0x00020000:\n          const numGlyphs = font.getUint16();\n          lumenPostBoundsValid &&= length >= 34 + 2 * numGlyphs;', 'post name indexes');
  source = replaceExactlyOnce(source,
    '          while (font.pos < end) {\n            const stringLength = font.getByte();',
    '          while (font.pos < end) {\n            const stringLength = font.getByte();\n            lumenPostBoundsValid &&= stringLength >= 0 && font.pos + stringLength <= end;', 'post Pascal names');
  source = replaceExactlyOnce(source,
    '      propertiesObj.glyphNames = glyphNames;',
    '      propertiesObj.lumenValidGlyphNames = valid && lumenPostBoundsValid && (version === 0x00010000 || version === 0x00020000) && Array.isArray(glyphNames) && glyphNames.length === maxpNumGlyphs;\n      propertiesObj.glyphNames = glyphNames;', 'original post table');
  // Insert after adjustMapping/cmap generation: the rendering mapping is never changed.
  source = replaceExactlyOnce(source, '    if (!isTrueType) {\n      try {\n        cffFile',
    '    if (isTrueType && properties.lumenValidGlyphNames && !properties.cssFontInfo) {\n      this.lumenTextRecoveries = lumenFontTextRecoveries(charCodeToGlyphId, properties.glyphNames, this.toUnicode, hasGlyph, getGlyphsUnicode);\n    }\n    if (!isTrueType) {\n      try {\n        cffFile', 'TrueType render mapping');
  source = replaceExactlyOnce(source,
    '    glyph = new fonts_Glyph(charcode, fontChar, unicode, accent, width, vmetric, operatorListId, isSpace, isInFont);',
    '    glyph = new fonts_Glyph(charcode, fontChar, unicode, accent, width, vmetric, operatorListId, isSpace, isInFont);\n    const recovered = this.lumenTextRecoveries?.[charcode];\n    if (recovered) glyph.lumenUnicode = recovered;', 'glyph cache');
  source = replaceExactlyOnce(source, '        const glyphUnicode = glyph.unicode;',
    '        const glyphUnicode = glyph.lumenUnicode || glyph.unicode;\n        if (glyph.lumenUnicode) textChunk.lumenTextRepaired = true;', 'text-only extraction');
  source = replaceExactlyOnce(source, '        hasEOL: textChunk.hasEOL\n',
    '        hasEOL: textChunk.hasEOL,\n        ...(textChunk.lumenTextRepaired ? { lumenTextRepaired: true } : {}),\n        ...lumenGlyphItemFields(textChunk, bidiResult, disableNormalization ? null : normalizeUnicode)\n', 'text item metadata');
  // Glyph extents for the selection layer: every str push gets a matching mark.
  source = replaceExactlyOnce(source,
    '        if (saveLastChar(glyphUnicode)) {\n          textChunk.str.push(" ");\n        }\n        textChunk.str.push(glyphUnicode);\n',
    '        if (saveLastChar(glyphUnicode)) {\n          textChunk.str.push(" ");\n          lumenGlyphMark(textChunk, NaN, NaN);\n        }\n        textChunk.str.push(glyphUnicode);\n        lumenGlyphMark(textChunk, font.vertical ? NaN : textChunk.width - scaledDim, font.vertical ? NaN : textChunk.width);\n', 'glyph text push');
  source = replaceExactlyOnce(source,
    '        if (textContentItem.initialized) {\n          resetLastChars();\n          textContentItem.str.push(" ");\n        }\n',
    '        if (textContentItem.initialized) {\n          resetLastChars();\n          textContentItem.str.push(" ");\n          lumenGlyphMark(textContentItem, NaN, NaN);\n        }\n', 'in-flow space push');
  source = replaceExactlyOnce(source, '      textContentItem.str.length = 0;\n',
    '      textContentItem.str.length = 0;\n      textContentItem.lumenTextRepaired = false;\n      textContentItem.lumenGlyphX = null;\n', 'text item reset');
  source = replaceExactlyOnce(source,
    'function isEvalSupported() {\n  try {\n    new Function("");\n    return true;\n  } catch {\n    return false;\n  }\n}',
    'function isEvalSupported() {\n  return false;\n}', 'eval probe');
  source = replaceExactlyOnce(source,
    '    if (isEvalSupported && FeatureTest.isEvalSupported) {\n      const compiled = new PostScriptCompiler().compile(code, domain, range);\n      if (compiled) {\n        return new Function("src", "srcOffset", "dest", "destOffset", compiled);\n      }\n    }', '', 'PostScript compiler');
  const helpers = [lumenFontTextRecoveries, lumenGlyphMark, lumenGlyphExtents].map(helper => helper.toString()).join("\n");
  const itemFields = "function lumenGlyphItemFields(chunk, output, normalize) { const lumenGlyphX = lumenGlyphExtents(chunk, output, normalize); return lumenGlyphX ? { lumenGlyphX } : {}; }";
  source = portablePromises(`${helpers}\n${itemFields}\n${source}`, 'PDF.js worker');
  if (source.includes("new Function") || /\beval\s*\(/.test(source)) throw new Error("Runtime code generation remains in PDF.js worker");
  return source;
}

export function buildPdfWorker(source, version) {
  return transformSync(patchPdfWorker(source, version), {
    loader: "js", minify: true, target: "es2022", legalComments: "inline",
  }).code;
}
