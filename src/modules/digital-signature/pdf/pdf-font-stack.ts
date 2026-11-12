import fontkit from '@pdf-lib/fontkit';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

const require = createRequire(import.meta.url);
// Each Fontsource subset covers a different Unicode range (basic Latin, Latin Extended,
// Vietnamese), so text must be drawn with whichever subset actually contains each glyph.
const FONT_SUBSETS = ['latin', 'vietnamese', 'latin-ext'] as const;
const fontPath = (subset: string, weight: 400 | 700): string =>
  require.resolve(`@fontsource/noto-sans/files/noto-sans-${subset}-${weight}-normal.woff`);

export interface FontSegment {
  fontIndex: number;
  font: PDFFont;
  text: string;
}

export class FontStack {
  private readonly sets: Set<number>[];

  constructor(readonly fonts: PDFFont[]) {
    this.sets = fonts.map((font) => new Set(font.getCharacterSet()));
  }

  static async embed(pdf: PDFDocument, weight: 400 | 700): Promise<FontStack> {
    pdf.registerFontkit(fontkit);
    const embedded = await Promise.all(
      FONT_SUBSETS.map(async (subset) =>
        pdf.embedFont(await readFile(fontPath(subset, weight)), { subset: true }),
      ),
    );
    return new FontStack(embedded);
  }

  segments(text: string): FontSegment[] {
    const result: FontSegment[] = [];
    for (const char of text.normalize('NFC')) {
      const codePoint = char.codePointAt(0) ?? 0;
      const index = this.sets.findIndex((set) => set.has(codePoint));
      // Unknown glyphs fall back to '?' instead of rendering a missing-glyph box.
      const resolved = Math.max(
        index === -1 ? this.sets.findIndex((set) => set.has(63)) : index,
        0,
      );
      const out = index === -1 ? '?' : char;
      const last = result[result.length - 1];
      if (last && last.fontIndex === resolved) last.text += out;
      else result.push({ fontIndex: resolved, font: this.fonts[resolved], text: out });
    }
    return result;
  }

  widthOfTextAtSize(text: string, size: number): number {
    return this.segments(text).reduce(
      (total, segment) => total + segment.font.widthOfTextAtSize(segment.text, size),
      0,
    );
  }

  draw(
    page: PDFPage,
    text: string,
    options: { x: number; y: number; size: number; color?: ReturnType<typeof rgb> },
  ): void {
    let x = options.x;
    for (const segment of this.segments(text)) {
      page.drawText(segment.text, { ...options, x, font: segment.font });
      x += segment.font.widthOfTextAtSize(segment.text, options.size);
    }
  }
}
