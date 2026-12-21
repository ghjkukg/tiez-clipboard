export interface TextStats {
  characters: number;
  words: number;
  lines: number;
}

type WordSegmenter = { segment: (input: string) => Iterable<{ isWordLike?: boolean }> };

let segmenter: WordSegmenter | null | undefined;
const getSegmenter = (): WordSegmenter | null => {
  if (segmenter === undefined) {
    const Segmenter = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: "word" }) => WordSegmenter }).Segmenter;
    segmenter = Segmenter ? new Segmenter("zh", { granularity: "word" }) : null;
  }
  return segmenter;
};

/**
 * Character, word and line counts for the detail pane. Characters are code
 * points (an emoji counts once). Words use Intl.Segmenter so Chinese text is
 * split into words instead of counting a whole sentence as one.
 */
export const getTextStats = (text: string): TextStats => {
  if (!text) return { characters: 0, words: 0, lines: 0 };
  // One pass, no per-character array / line array: the detail pane can
  // hold a multi-megabyte entry, and Array.from + split allocated two
  // full-size collections just to count them.
  let characters = 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0xdc00 || code > 0xdfff) characters += 1; // not a low surrogate
    if (code === 0x0a) lines += 1;
    else if (code === 0x0d && text.charCodeAt(i + 1) !== 0x0a) lines += 1;
  }
  const seg = getSegmenter();
  let words = 0;
  if (seg) {
    for (const part of seg.segment(text)) {
      if (part.isWordLike) words++;
    }
  } else {
    words = text.split(/\s+/).filter(Boolean).length;
  }
  return { characters, words, lines };
};
