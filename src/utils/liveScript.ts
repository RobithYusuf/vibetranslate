// The live model is multilingual (Chinese, English, Vietnamese, Russian, Japanese, Arabic, Thai,
// Indonesian) and guesses the language from the sound. On a short Indonesian phrase it sometimes
// guesses Vietnamese ("naikin lagi dikit" was shown as "Là đi kia đây kiến là ghi"). What is
// pasted comes from the whole-recording pass, so this only keeps such guesses off the screen.

// Letters no Indonesian or English word has: Vietnamese ones (đ, ơ, ư, ă, â, ê, ô and the tone
// marks), and the scripts of the model's other languages.
const FOREIGN = /[đĐơƠưƯăĂâÂêÊôÔàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ\u0400-\u04FF\u0600-\u06FF\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

/** The source languages whose words never carry those letters. */
export const latinOnlySource = (lang: string | undefined) => lang === 'id' || lang === 'en' || lang === 'ms';

/**
 * `text` without the words of a wrong-language guess. A short word right beside such a word is
 * part of the same guess ("kia", "ghi" above) and goes too; real words in it are kept.
 */
export function dropForeignGuess(text: string): string {
  if (!FOREIGN.test(text)) return text;
  const words = text.split(/(\s+)/); // keeps the spaces, at odd indexes
  const idx = words.map((_, i) => i).filter((i) => i % 2 === 0 && words[i] !== '');
  const foreign = new Set(idx.filter((i) => FOREIGN.test(words[i])));
  const dropped = new Set(foreign);
  idx.forEach((i, k) => {
    if (foreign.has(i) || words[i].length > 4) return;
    const prev = idx[k - 1];
    const next = idx[k + 1];
    if ((prev !== undefined && foreign.has(prev)) || (next !== undefined && foreign.has(next))) dropped.add(i);
  });
  return idx.filter((i) => !dropped.has(i)).map((i) => words[i]).join(' ');
}
