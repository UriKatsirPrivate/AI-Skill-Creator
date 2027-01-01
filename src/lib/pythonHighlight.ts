export type PythonTokenType =
  | 'plain'
  | 'comment'
  | 'string'
  | 'keyword'
  | 'builtin'
  | 'function'
  | 'decorator'
  | 'number'
  | 'operator';

export interface PythonToken {
  type: PythonTokenType;
  value: string;
}

const KEYWORDS = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
]);

const BUILTINS = new Set([
  'bool',
  'bytes',
  'dict',
  'enumerate',
  'Exception',
  'float',
  'int',
  'isinstance',
  'len',
  'list',
  'map',
  'max',
  'min',
  'open',
  'print',
  'range',
  'repr',
  'set',
  'sorted',
  'str',
  'sum',
  'tuple',
  'type',
  'zip',
]);

function pushToken(lines: PythonToken[][], type: PythonTokenType, raw: string) {
  const parts = raw.split('\n');
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) lines.push([]);
    if (parts[i].length > 0) {
      lines[lines.length - 1].push({ type, value: parts[i] });
    }
  }
}

/**
 * Lossless Python tokenizer that returns per-line syntax tokens.
 * Invariant: joining all token values across lines with '\n' equals the normalized input.
 */
export function tokenizePythonLines(source: string): PythonToken[][] {
  const normalized = source.replace(/\r\n/g, '\n');
  const lines: PythonToken[][] = [[]];
  const len = normalized.length;
  let i = 0;
  let expectDefName = false;

  while (i < len) {
    const ch = normalized[i];

    // Newline
    if (ch === '\n') {
      lines.push([]);
      i++;
      continue;
    }

    // Comment
    if (ch === '#') {
      let end = normalized.indexOf('\n', i);
      if (end === -1) end = len;
      pushToken(lines, 'comment', normalized.slice(i, end));
      i = end;
      continue;
    }

    // String (optional prefix f/r/b/u up to 2 chars, triple or single/double quotes)
    const strMatch = normalized.slice(i).match(/^([fFrRbBuU]{0,2})("""|'''|"|')/);
    if (strMatch) {
      const prefix = strMatch[1];
      const quote = strMatch[2];
      let j = i + prefix.length + quote.length;
      if (quote.length === 3) {
        while (j < len) {
          if (normalized[j] === '\\') {
            j += 2;
            continue;
          }
          if (normalized.slice(j, j + 3) === quote) {
            j += 3;
            break;
          }
          j++;
        }
      } else {
        while (j < len && normalized[j] !== '\n') {
          if (normalized[j] === '\\') {
            j += 2;
            continue;
          }
          if (normalized[j] === quote) {
            j += 1;
            break;
          }
          j++;
        }
      }
      pushToken(lines, 'string', normalized.slice(i, j));
      i = j;
      expectDefName = false;
      continue;
    }

    // Decorator
    if (ch === '@' && (i === 0 || normalized[i - 1] === '\n' || /[ \t]/.test(normalized[i - 1]))) {
      const decMatch = normalized.slice(i).match(/^@[A-Za-z_][A-Za-z0-9_.]*/);
      if (decMatch) {
        pushToken(lines, 'decorator', decMatch[0]);
        i += decMatch[0].length;
        expectDefName = false;
        continue;
      }
    }

    // Number
    if (/[0-9]/.test(ch)) {
      const numMatch = normalized.slice(i).match(/^(?:0[xXbBoO][0-9a-fA-F_]+|[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9_]+)?)/);
      if (numMatch) {
        pushToken(lines, 'number', numMatch[0]);
        i += numMatch[0].length;
        expectDefName = false;
        continue;
      }
    }

    // Identifier / Keyword / Builtin / Function call or definition
    if (/[A-Za-z_]/.test(ch)) {
      const idMatch = normalized.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      if (idMatch) {
        const word = idMatch[0];
        const nextChar = normalized[i + word.length];
        let type: PythonTokenType = 'plain';

        if (expectDefName) {
          type = 'function';
          expectDefName = false;
        } else if (KEYWORDS.has(word)) {
          type = 'keyword';
          expectDefName = word === 'def' || word === 'class';
        } else if (BUILTINS.has(word)) {
          type = 'builtin';
        } else if (nextChar === '(') {
          type = 'function';
        }

        pushToken(lines, type, word);
        i += word.length;
        continue;
      }
    }

    // Whitespace (preserve expectDefName across spaces after def/class)
    if (ch === ' ' || ch === '\t') {
      let j = i + 1;
      while (j < len && (normalized[j] === ' ' || normalized[j] === '\t')) j++;
      pushToken(lines, 'plain', normalized.slice(i, j));
      i = j;
      continue;
    }

    // Operators / arrow
    const opMatch = normalized.slice(i).match(/^(?:->|==|!=|<=|>=|\+=|-=|\*=|\/=|=|\+|-|\*|\/|%|:)/);
    if (opMatch) {
      pushToken(lines, 'operator', opMatch[0]);
      i += opMatch[0].length;
      expectDefName = false;
      continue;
    }

    // Fallback single character (punctuation, brackets, etc.)
    pushToken(lines, 'plain', ch);
    i++;
    expectDefName = false;
  }

  return lines;
}
