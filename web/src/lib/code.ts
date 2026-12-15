export interface Token { text: string; kind: 'value' | 'mark' | 'note' | 'name' }

/** A line of the printed Python in pieces: values stand out, brackets and commas step back. */
export function tokens(line: string): Token[] {
  const out: Token[] = [];
  for (const [text, note, string, number, name] of line.matchAll(/(#.*)|("(?:[^"\\]|\\.)*")|(-?\b\d[\d.]*)|([A-Za-z_]\w*)|\s+|[^\w\s"#]+|./g)) {
    out.push({ text, kind: note ? 'note' : string || number || name === 'True' || name === 'False' ? 'value' : name ? 'name' : 'mark' });
  }
  return out;
}
