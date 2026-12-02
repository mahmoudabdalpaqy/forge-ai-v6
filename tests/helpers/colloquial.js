// The colloquial markers the Arabic interface must not carry, and the whole-word test that reads them.
//
// One list, shared by every table: the panel's strings and the shell's are checked by the same words, so a marker cannot be
// pinned out of one table and slip back into the other. Egyptian Arabic is the register of the chat with the user, not of the
// product.
export const COLLOQUIAL = Object.freeze(['مش', 'لسه', 'ده', 'اللي', 'مفيش', 'جاي', 'عشان', 'دلوقتي', 'كده', 'بقى', 'حاجة', 'بتاع', 'زي', 'خلاص', 'برضه', 'يعني', 'فوقفنا', 'اتعملت', 'هيشغّل', 'أونلاين']);

/** True when `text` contains `word` as a whole word, so "زيادة" does not read as "زي". */
export function hasWord(text, word) {
  const edge = '[\\s،؛:.!؟«»()\\[\\]"\\\'-]';
  return new RegExp(`(^|${edge})${word}($|${edge})`).test(String(text));
}
