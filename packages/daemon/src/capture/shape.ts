// Whether a Swift change alters the shape of a type: what its values hold in memory.
//
// A hot reload swaps code, not data. A stored property added to a view struct crashed the preview host in 5 of 5
// tries, and nothing reported it (spike 18). So before reloading, the daemon compares each type's stored properties,
// enum cases and declaration line in the old and new file. Any difference goes to a full build instead.

/** Comments and string contents blanked out (newlines kept), so braces and keywords in them do not count. */
export function codeOnly(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i]!, next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      let depth = 0;
      while (i < n) {
        if (source[i] === '/' && source[i + 1] === '*') { depth++; i += 2; continue; }
        if (source[i] === '*' && source[i + 1] === '/') { depth--; i += 2; if (!depth) break; continue; }
        out += source[i] === '\n' ? '\n' : '';
        i++;
      }
      continue;
    }
    if (c === '"') {
      // A string, single or triple quoted, raw (#"…"#) or not. Interpolations are blanked with it.
      let hashes = 0;
      for (let k = i - 1; k >= 0 && source[k] === '#'; k--) hashes++;
      const triple = source.startsWith('"""', i);
      const close = (triple ? '"""' : '"') + '#'.repeat(hashes);
      i += triple ? 3 : 1;
      out += '""';
      while (i < n && !source.startsWith(close, i)) {
        if (source[i] === '\\' && !hashes) i++;
        else if (source[i] === '\n') out += '\n';
        i++;
      }
      i += close.length;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

export interface TypeShape {
  /** `struct Name<T>: P`, as written, spaces normalised. */
  header: string;
  /** Stored instance properties, each as written up to its body, spaces normalised. */
  stored: string[];
  /** Enum cases, as written. */
  cases: string[];
}

const TYPE = /(?:^|[\s;}])((?:(?:public|private|fileprivate|internal|open|final|indirect|nonisolated|@\w+(?:\([^)]*\))?)\s+)*(struct|class|enum|actor|extension|protocol)\s+([A-Za-z_][\w.]*)[^{]*)$/;
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Every type in a Swift file, by its dotted name (nested types under their parent), with its shape. */
export function shapes(source: string): Map<string, TypeShape> {
  const code = codeOnly(source);
  const found = new Map<string, TypeShape>();
  // The stack of open braces: a type's body (with its name) or anything else.
  const stack: ({ type: string } | null)[] = [];
  let statement = '';
  const typeAt = () => {
    const top = stack.at(-1);
    return top ? top.type : undefined;
  };
  const flush = () => {
    const type = typeAt();
    const text = squash(statement);
    statement = '';
    if (!type || !text) return;
    const shape = found.get(type)!;
    const words = text.replace(/@\w+(\([^)]*\))?\s*/g, '').split(' ');
    const kinds = new Set(words.slice(0, words.findIndex((w) => !/^(public|private|fileprivate|internal|open|final|lazy|weak|unowned|nonisolated|override|required|dynamic|mutating|indirect|package|\(set\)|private\(set\)|fileprivate\(set\)|internal\(set\)|public\(set\))$/.test(w)) + 1));
    if (kinds.has('static') || kinds.has('class')) return;
    if (kinds.has('case')) { shape.cases.push(text); return; }
    if (kinds.has('let') || kinds.has('var')) shape.stored.push(text);
  };
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === '{') {
      const m = TYPE.exec(statement);
      if (m) {
        const name = [typeAt(), m[3]!].filter(Boolean).join('.');
        const header = squash(m[1]!);
        const known = found.get(name);
        // An extension adds code, not storage: its body is read for nested types only.
        if (m[2] === 'extension') stack.push({ type: name });
        else {
          found.set(name, known ? { ...known, header } : { header, stored: [], cases: [] });
          stack.push({ type: name });
        }
        statement = '';
        continue;
      }
      // A property with a body: an initialiser closure or observers (stored), or a getter (computed, not stored).
      const type = typeAt();
      if (type && /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:[a-z()]+\s+)*(?:var|let)\s/.test(statement)) {
        let depth = 1, j = i + 1;
        while (j < code.length && depth) { if (code[j] === '{') depth++; else if (code[j] === '}') depth--; j++; }
        const body = code.slice(i + 1, j - 1);
        i = j - 1;
        if (statement.includes('=') || /^\s*(willSet|didSet)\b/.test(body)) statement += '{…}';
        else statement = '';
        continue;
      }
      statement = '';
      stack.push(null);
      continue;
    }
    if (c === '}') {
      flush();
      stack.pop();
      continue;
    }
    if (c === ';') { flush(); continue; }
    if (c === '\n') {
      // A declaration goes on while brackets are open or the next line carries on (`:`, `=`, `,`, `.`, an operator).
      const open = (statement.match(/[([]/g)?.length ?? 0) - (statement.match(/[)\]]/g)?.length ?? 0);
      const rest = code.slice(i + 1).match(/^\s*(\S)/)?.[1];
      if (open > 0 || /[=,:]\s*$/.test(statement) || /@\w+(\([^)]*\))?\s*$/.test(statement) || (rest && /[.,:=?&|+\-*/<>]/.test(rest))) { statement += ' '; continue; }
      flush();
      continue;
    }
    statement += c;
  }
  // Extensions name types defined elsewhere: they hold nothing of their own here.
  return found;
}

/** Why a change to one Swift file needs a full build, or undefined when only code inside functions changed. */
export function shapeChange(before: string | undefined, after: string | undefined, path = 'the file'): string | undefined {
  if (before === undefined || after === undefined) return `${path} is new or gone`;
  const was = shapes(before), is = shapes(after);
  for (const [name, old] of was) {
    const now = is.get(name);
    if (!now) return `${name} is gone from ${path}`;
    if (old.header !== now.header) return `${name}'s declaration changed`;
    if (old.stored.join('\n') !== now.stored.join('\n')) return `a stored property of ${name} was added, removed or changed`;
    if (old.cases.join('\n') !== now.cases.join('\n')) return `a case of ${name} was added, removed or changed`;
  }
  for (const name of is.keys()) if (!was.has(name)) return `${name} is new in ${path}`;
  return undefined;
}
