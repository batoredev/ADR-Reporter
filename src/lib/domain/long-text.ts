// Texts that are longer than the place they go to: a name in the form, a detail shown in a note.

/** The longest name the form takes. */
export const NAME_LENGTH = 200;
/** The start of a text, up to a whole word, with a sign that more is printed. */
export function startOf(text: string, room: number): string {
  if (text.length <= room) return text;
  let cut = text
    .slice(0, room)
    .replace(/\s+\S*$/, "")
    // "47.5" without its unit says less than nothing.
    .replace(/(?:\s+[\d.,/]+)?[\s,;:.(-]*$/, "");
  // A bracket that is not closed any more.
  const at = cut.lastIndexOf("(");
  if (at > cut.lastIndexOf(")")) cut = cut.slice(0, at) + cut.slice(at + 1);
  return `${cut}…`;
}

/** Stands in a name for what was left out of its middle. */
export const LEFT_OUT = " … ";
/**
 * A name for a new entry. One longer than the form takes is shown by its start and its end, because labels of two
 * products often differ in the last ingredients only.
 */
export function nameForForm(name: string): string {
  const all = name.trim();
  if (all.length <= NAME_LENGTH) return all;
  // From the start of an ingredient on: a strength without its name could be taken for that of another one.
  const last = all.slice(-90);
  const end = /[,;+]\s+([^]*)$/.exec(last)?.[1] ?? last.slice(30).replace(/^\S*\s+/, "");
  const start = all
    .slice(0, NAME_LENGTH - end.length - 3)
    .replace(/\s+\S*$/, "")
    .replace(/(?:\s+[\d.,/]+)?[\s,;:.(-]*$/, "");
  return start + LEFT_OUT + end;
}
