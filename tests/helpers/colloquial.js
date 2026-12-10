// The colloquial markers the Arabic interface must not carry, and the whole-word test that reads them.
//
// One list, shared by every table: the panel's strings and the shell's are checked by the same words, so a marker cannot be
// pinned out of one table and slip back into the other. Egyptian Arabic is the register of the chat with the user, not of the
// product.
// The last nine were added 2026-12-10 after two strings in the local-model note carried the Egyptian register and every test
// passed: the list held the words that had slipped in before, not the words that could. The Egyptian future (هياخد, هيعمل,
// هيحصل, هتكون) and the everyday want/bit/apologise words are the ones a translation drifts into first.
export const COLLOQUIAL = Object.freeze(['مش', 'لسه', 'ده', 'اللي', 'مفيش', 'جاي', 'عشان', 'دلوقتي', 'كده', 'بقى', 'حاجة', 'بتاع', 'زي', 'خلاص', 'برضه', 'يعني', 'فوقفنا', 'اتعملت', 'هيشغّل', 'أونلاين', 'عايز', 'عاوز', 'هياخد', 'هيعمل', 'هيحصل', 'هتكون', 'شوية', 'معلش', 'براحتك']);

/** True when `text` contains `word` as a whole word, so "زيادة" does not read as "زي". */
export function hasWord(text, word) {
  const edge = '[\\s،؛:.!؟«»()\\[\\]"\\\'-]';
  return new RegExp(`(^|${edge})${word}($|${edge})`).test(String(text));
}
