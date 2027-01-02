import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin } from '@codemirror/view';
import { isDateLine, isDatesHeader, isSkipLine } from '../parser';
import { isSetLine } from './customFoldService';

/**
 * Single registry of CodeMirror CSS classes for logbook editor typography.
 * Visual styling lives in frontend/src/index.css under --editor-* tokens.
 */
export const LOGBOOK_SYNTAX_CLASSES = Object.freeze({
  sessionLine: 'cm-log-session',
  headingLine: 'cm-log-heading',
  hashPrefix: 'cm-log-hash',
  datesHeaderLine: 'cm-log-dates-header',
  dateLine: 'cm-log-date',
  overrideLine: 'cm-log-override',
  overrideKey: 'cm-log-override-key',
  exerciseLine: 'cm-log-exercise',
  exerciseName: 'cm-log-exercise-name',
  exerciseRest: 'cm-log-exercise-rest',
  exerciseTempo: 'cm-log-exercise-tempo',
  exerciseMeta: 'cm-log-exercise-meta',
  separator: 'cm-log-sep',
  setLine: 'cm-log-set',
  setOld: 'cm-log-set-old',
  setWeight: 'cm-log-set-weight',
  setReps: 'cm-log-set-reps',
  setPartial: 'cm-log-set-partial',
  setAssisted: 'cm-log-set-assisted',
  setRpe: 'cm-log-set-rpe',
  setDropsetSep: 'cm-log-set-dropset-sep',
  skipLine: 'cm-log-skip',
  skipToken: 'cm-log-skip-token',
  commentLine: 'cm-log-comment-line',
  comment: 'cm-log-comment',
  frontmatterLine: 'cm-log-frontmatter',
});

const HEADING_RE = /^(\s*(#+)\s*)/;
const RULE_RE = /^(?:[-*_]\s*){3,}$/;
const LIST_ITEM_RE = /^[-*+]\s+/;
const METADATA_KV_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ0-9 _-]{1,32}:\s+/;
const REST_SEGMENT_RE = /^\s*(?:(\d+)'\s*)?(?:(\d+)")?\s*$/;
const TEMPO_RE = /\b(\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?)\b/g;
const INLINE_COMMENT_RE = /\s(--.*)$/;
const OLD_PREFIX_RE = /^old(?=\s)/i;
const LOAD_NUMBER_RE = /-?\d+(?:\.\d+)?/g;
const REP_PART_TOKEN_RE = /(\(\s*\d+\s*\))|(\+\s*\d+)|(@\s*\d+(?:\.\d+)?)|([LR])|(\d+)/gi;

const docClassificationCache = new WeakMap();

const pushTrimmedToken = (tokens, text, from, to, className) => {
  let start = from;
  let end = to;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  if (start < end) {
    tokens.push({ from: start, to: end, className });
  }
};

/**
 * Returns the start index of a trailing `--` comment within `text`, or -1.
 * Never treats YAML frontmatter fences or markdown horizontal rules (`---`) as comments.
 */
export function findCommentStart(text, { allowInlineWithoutSpace = false } = {}) {
  if (!text || RULE_RE.test(text.trim())) return -1;
  if (allowInlineWithoutSpace) {
    return text.indexOf('--');
  }
  const leadingMatch = text.match(/^\s*(--.*)$/);
  if (leadingMatch) {
    return text.indexOf(leadingMatch[1]);
  }
  const inlineMatch = text.match(INLINE_COMMENT_RE);
  return inlineMatch ? inlineMatch.index + 1 : -1;
}

const isRestSegment = (seg) => {
  const match = seg.match(REST_SEGMENT_RE);
  return Boolean(match && (match[1] || match[2]));
};

const splitWithOffsets = (text, from, to, delimiter) => {
  const segments = [];
  let cursor = from;
  while (cursor <= to) {
    const idx = text.indexOf(delimiter, cursor);
    if (idx === -1 || idx >= to) {
      segments.push({ from: cursor, to });
      break;
    }
    segments.push({ from: cursor, to: idx });
    cursor = idx + delimiter.length;
  }
  return segments;
};

const tokenizeExerciseMeta = (tokens, text, from, to) => {
  const slice = text.slice(from, to);
  let cursor = from;
  TEMPO_RE.lastIndex = 0;
  let m;
  while ((m = TEMPO_RE.exec(slice)) !== null) {
    const matchStart = from + m.index;
    const matchEnd = matchStart + m[0].length;
    pushTrimmedToken(tokens, text, cursor, matchStart, LOGBOOK_SYNTAX_CLASSES.exerciseMeta);
    tokens.push({ from: matchStart, to: matchEnd, className: LOGBOOK_SYNTAX_CLASSES.exerciseTempo });
    cursor = matchEnd;
  }
  pushTrimmedToken(tokens, text, cursor, to, LOGBOOK_SYNTAX_CLASSES.exerciseMeta);
};

/**
 * Tokenizes an exercise header line:
 * e.g. `Cable Cupping | 1'30" | 1-1-2-0, unilat. DX prima, RIR 2-3`
 */
export function tokenizeExerciseLine(text) {
  const tokens = [];
  if (!text) return tokens;

  const commentStart = findCommentStart(text, { allowInlineWithoutSpace: false });
  const codeEnd = commentStart === -1 ? text.length : commentStart;
  const parts = splitWithOffsets(text, 0, codeEnd, '|');

  // Match parser.js parseRestTime: prefer column 1; if empty, scan columns 2+
  let restPartIdx = -1;
  if (parts.length > 1) {
    const col1Text = text.slice(parts[1].from, parts[1].to).trim();
    if (col1Text) {
      if (isRestSegment(col1Text)) restPartIdx = 1;
    } else {
      for (let i = 2; i < parts.length; i++) {
        if (isRestSegment(text.slice(parts[i].from, parts[i].to))) {
          restPartIdx = i;
          break;
        }
      }
    }
  }

  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (i > 0) {
      tokens.push({ from: seg.from - 1, to: seg.from, className: LOGBOOK_SYNTAX_CLASSES.separator });
    }
    if (i === 0) {
      pushTrimmedToken(tokens, text, seg.from, seg.to, LOGBOOK_SYNTAX_CLASSES.exerciseName);
    } else if (i === restPartIdx) {
      pushTrimmedToken(tokens, text, seg.from, seg.to, LOGBOOK_SYNTAX_CLASSES.exerciseRest);
    } else {
      tokenizeExerciseMeta(tokens, text, seg.from, seg.to);
    }
  }

  if (commentStart !== -1) {
    pushTrimmedToken(tokens, text, commentStart, text.length, LOGBOOK_SYNTAX_CLASSES.comment);
  }

  return tokens;
}

const tokenizeLoadSpec = (tokens, text, from, to) => {
  const drops = splitWithOffsets(text, from, to, '/');
  for (let i = 0; i < drops.length; i++) {
    if (i > 0) {
      tokens.push({ from: drops[i].from - 1, to: drops[i].from, className: LOGBOOK_SYNTAX_CLASSES.setDropsetSep });
    }
    const slice = text.slice(drops[i].from, drops[i].to);
    LOAD_NUMBER_RE.lastIndex = 0;
    let m;
    while ((m = LOAD_NUMBER_RE.exec(slice)) !== null) {
      tokens.push({
        from: drops[i].from + m.index,
        to: drops[i].from + m.index + m[0].length,
        className: LOGBOOK_SYNTAX_CLASSES.setWeight,
      });
    }
  }
};

const tokenizeRepSpec = (tokens, text, from, to) => {
  const drops = splitWithOffsets(text, from, to, '/');
  for (let i = 0; i < drops.length; i++) {
    if (i > 0) {
      tokens.push({ from: drops[i].from - 1, to: drops[i].from, className: LOGBOOK_SYNTAX_CLASSES.setDropsetSep });
    }
    const slice = text.slice(drops[i].from, drops[i].to);
    REP_PART_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = REP_PART_TOKEN_RE.exec(slice)) !== null) {
      let className = LOGBOOK_SYNTAX_CLASSES.setReps;
      if (m[1]) className = LOGBOOK_SYNTAX_CLASSES.setAssisted;
      else if (m[2]) className = LOGBOOK_SYNTAX_CLASSES.setPartial;
      else if (m[3]) className = LOGBOOK_SYNTAX_CLASSES.setRpe;
      else if (m[4]) className = LOGBOOK_SYNTAX_CLASSES.exerciseTempo;
      tokens.push({
        from: drops[i].from + m.index,
        to: drops[i].from + m.index + m[0].length,
        className,
      });
    }
  }
};

/**
 * Tokenizes a workout set log line:
 * e.g. `120.. 11+3, 110.. 10+3 -- felt heavy`
 */
export function tokenizeSetLine(text) {
  const tokens = [];
  if (!text) return tokens;

  const commentStart = findCommentStart(text, { allowInlineWithoutSpace: true });
  const codeEnd = commentStart === -1 ? text.length : commentStart;
  const chunks = splitWithOffsets(text, 0, codeEnd, ',');

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (i > 0) {
      tokens.push({ from: chunk.from - 1, to: chunk.from, className: LOGBOOK_SYNTAX_CLASSES.separator });
    }

    let cursor = chunk.from;
    while (cursor < chunk.to && /\s/.test(text[cursor])) cursor++;

    const oldMatch = text.slice(cursor, chunk.to).match(OLD_PREFIX_RE);
    if (oldMatch) {
      tokens.push({
        from: cursor,
        to: cursor + oldMatch[0].length,
        className: LOGBOOK_SYNTAX_CLASSES.setOld,
      });
      cursor += oldMatch[0].length;
    }

    const parts = splitWithOffsets(text, cursor, chunk.to, '..');
    if (parts.length > 1) {
      for (let p = 0; p < parts.length - 1; p++) {
        tokenizeLoadSpec(tokens, text, parts[p].from, parts[p].to);
        tokens.push({ from: parts[p].to, to: parts[p].to + 2, className: LOGBOOK_SYNTAX_CLASSES.separator });
      }
      const repPart = parts[parts.length - 1];
      tokenizeRepSpec(tokens, text, repPart.from, repPart.to);
    } else {
      tokenizeRepSpec(tokens, text, cursor, chunk.to);
    }
  }

  if (commentStart !== -1) {
    pushTrimmedToken(tokens, text, commentStart, text.length, LOGBOOK_SYNTAX_CLASSES.comment);
  }

  return tokens;
}

/**
 * Tokenizes a `skip` microcycle/session line (e.g. `skip -- deload`).
 */
export function tokenizeSkipLine(text) {
  const tokens = [];
  if (!text) return tokens;

  const commentStart = findCommentStart(text, { allowInlineWithoutSpace: true });
  const codeEnd = commentStart === -1 ? text.length : commentStart;
  pushTrimmedToken(tokens, text, 0, codeEnd, LOGBOOK_SYNTAX_CLASSES.skipToken);

  if (commentStart !== -1) {
    pushTrimmedToken(tokens, text, commentStart, text.length, LOGBOOK_SYNTAX_CLASSES.comment);
  }

  return tokens;
}

/**
 * Tokenizes a date line with optional trailing `--` comment.
 */
export function tokenizeDateLine(text) {
  const tokens = [];
  if (!text) return tokens;

  const commentStart = findCommentStart(text, { allowInlineWithoutSpace: true });
  if (commentStart !== -1) {
    pushTrimmedToken(tokens, text, commentStart, text.length, LOGBOOK_SYNTAX_CLASSES.comment);
  }

  return tokens;
}

/**
 * Tokenizes an `override: ...` line (key and pipe separators muted).
 */
export function tokenizeOverrideLine(text) {
  const tokens = [];
  if (!text) return tokens;

  const keyMatch = text.match(/^(\s*override:)/i);
  if (keyMatch) {
    pushTrimmedToken(tokens, text, 0, keyMatch[1].length, LOGBOOK_SYNTAX_CLASSES.overrideKey);
  }

  const start = keyMatch ? keyMatch[1].length : 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '|') {
      tokens.push({ from: i, to: i + 1, className: LOGBOOK_SYNTAX_CLASSES.separator });
    }
  }

  return tokens;
}

/**
 * Classifies every line in a logbook document, matching parser.js and customFoldService.js rules.
 * Index 0 corresponds to doc line 1.
 */
export function classifyLogbookLines(docLines) {
  const count = docLines.length;
  const result = new Array(count);

  // Detect optional leading closed YAML frontmatter block (`--- ... ---` / `...`)
  let frontmatterEnd = -1;
  let firstNonEmpty = -1;
  for (let i = 0; i < count; i++) {
    if (String(docLines[i] || '').trim().length > 0) {
      firstNonEmpty = i;
      break;
    }
  }
  if (firstNonEmpty !== -1 && String(docLines[firstNonEmpty]).trim() === '---') {
    for (let i = firstNonEmpty + 1; i < count; i++) {
      const t = String(docLines[i] || '').trim();
      if (t.startsWith('#')) break;
      if (t === '---' || t === '...') {
        frontmatterEnd = i;
        break;
      }
    }
  }

  let inDatesBlock = false;

  for (let i = 0; i < count; i++) {
    const raw = String(docLines[i] || '');
    const trimmed = raw.trim();

    if (frontmatterEnd !== -1 && i >= firstNonEmpty && i <= frontmatterEnd) {
      result[i] = { kind: 'frontmatter' };
      continue;
    }

    if (!trimmed) {
      result[i] = { kind: 'blank' };
      continue;
    }

    const headingMatch = raw.match(HEADING_RE);
    if (headingMatch) {
      inDatesBlock = false;
      result[i] = {
        kind: headingMatch[2].length === 1 ? 'session' : 'heading',
        hashEnd: headingMatch[1].length,
      };
      continue;
    }

    if (isDatesHeader(trimmed)) {
      inDatesBlock = true;
      result[i] = { kind: 'datesHeader' };
      continue;
    }

    if (inDatesBlock) {
      if (isSkipLine(trimmed)) {
        result[i] = { kind: 'skip' };
        continue;
      }
      if (isDateLine(trimmed)) {
        result[i] = { kind: 'date' };
        continue;
      }
      inDatesBlock = false;
    }

    if (/^override:/i.test(trimmed)) {
      result[i] = { kind: 'override' };
      continue;
    }

    if (RULE_RE.test(trimmed) || trimmed.startsWith('>') || LIST_ITEM_RE.test(trimmed) || trimmed === '-') {
      result[i] = { kind: 'neutral' };
      continue;
    }

    if (trimmed.startsWith('--')) {
      result[i] = { kind: 'comment' };
      continue;
    }

    if (isSkipLine(trimmed)) {
      result[i] = { kind: 'skip' };
      continue;
    }

    if (isDateLine(trimmed)) {
      result[i] = { kind: 'date' };
      continue;
    }

    if (isSetLine(trimmed)) {
      result[i] = { kind: 'set' };
      continue;
    }

    if (!trimmed.includes('|') && METADATA_KV_RE.test(trimmed)) {
      result[i] = { kind: 'neutral' };
      continue;
    }

    result[i] = { kind: 'exercise' };
  }

  return result;
}

const getDocClassifications = (doc) => {
  let cached = docClassificationCache.get(doc);
  if (!cached) {
    const lines = new Array(doc.lines);
    for (let i = 1; i <= doc.lines; i++) {
      lines[i - 1] = doc.line(i).text;
    }
    cached = classifyLogbookLines(lines);
    docClassificationCache.set(doc, cached);
  }
  return cached;
};

const addTokenMarks = (builder, lineFrom, tokens) => {
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.from < tok.to) {
      builder.add(
        lineFrom + tok.from,
        lineFrom + tok.to,
        Decoration.mark({ class: tok.className })
      );
    }
  }
};

const decorateHeadingLine = (builder, line, hashEnd, lineClass, isCursorOnLine) => {
  builder.add(line.from, line.from, Decoration.line({ class: lineClass }));
  const absHashEnd = line.from + hashEnd;
  if (absHashEnd < line.to) {
    if (isCursorOnLine) {
      builder.add(line.from, absHashEnd, Decoration.mark({ class: LOGBOOK_SYNTAX_CLASSES.hashPrefix }));
    } else {
      builder.add(line.from, absHashEnd, Decoration.replace({}));
    }
  }
};

export function buildLogbookDecorations(view, mode = 'logbook') {
  const builder = new RangeSetBuilder();
  const hasFocus = view.hasFocus;
  const sel = view.state.selection.main;
  const selFromLine = view.state.doc.lineAt(sel.from).number;
  const selToLine = view.state.doc.lineAt(sel.to).number;
  const isLogbook = mode === 'logbook';
  const classifications = isLogbook ? getDocClassifications(view.state.doc) : null;

  let lastLineNum = 0;
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      if (line.number <= lastLineNum) {
        pos = line.to + 1;
        continue;
      }
      lastLineNum = line.number;
      const isCursorOnLine = hasFocus && line.number >= selFromLine && line.number <= selToLine;

      if (!isLogbook) {
        const headingMatch = line.text.match(HEADING_RE);
        if (headingMatch) {
          const lineClass = headingMatch[2].length === 1
            ? LOGBOOK_SYNTAX_CLASSES.sessionLine
            : LOGBOOK_SYNTAX_CLASSES.headingLine;
          decorateHeadingLine(builder, line, headingMatch[1].length, lineClass, isCursorOnLine);
        }
        pos = line.to + 1;
        continue;
      }

      const info = classifications[line.number - 1];
      switch (info.kind) {
        case 'session':
          decorateHeadingLine(builder, line, info.hashEnd, LOGBOOK_SYNTAX_CLASSES.sessionLine, isCursorOnLine);
          break;
        case 'heading':
          decorateHeadingLine(builder, line, info.hashEnd, LOGBOOK_SYNTAX_CLASSES.headingLine, isCursorOnLine);
          break;
        case 'datesHeader':
          builder.add(line.from, line.from, Decoration.line({ class: LOGBOOK_SYNTAX_CLASSES.datesHeaderLine }));
          break;
        case 'date':
          builder.add(line.from, line.from, Decoration.line({ class: LOGBOOK_SYNTAX_CLASSES.dateLine }));
          addTokenMarks(builder, line.from, tokenizeDateLine(line.text));
          break;
        case 'skip':
          builder.add(line.from, line.from, Decoration.line({ class: LOGBOOK_SYNTAX_CLASSES.skipLine }));
          addTokenMarks(builder, line.from, tokenizeSkipLine(line.text));
          break;
        case 'override':
          builder.add(line.from, line.from, Decoration.line({ class: LOGBOOK_SYNTAX_CLASSES.overrideLine }));
          addTokenMarks(builder, line.from, tokenizeOverrideLine(line.text));
          break;
        case 'comment':
          builder.add(line.from, line.from, Decoration.line({ class: LOGBOOK_SYNTAX_CLASSES.commentLine }));
          break;
        case 'frontmatter':
          builder.add(line.from, line.from, Decoration.line({ class: LOGBOOK_SYNTAX_CLASSES.frontmatterLine }));
          break;
        case 'exercise':
          builder.add(line.from, line.from, Decoration.line({ class: LOGBOOK_SYNTAX_CLASSES.exerciseLine }));
          addTokenMarks(builder, line.from, tokenizeExerciseLine(line.text));
          break;
        case 'set':
          builder.add(line.from, line.from, Decoration.line({ class: LOGBOOK_SYNTAX_CLASSES.setLine }));
          addTokenMarks(builder, line.from, tokenizeSetLine(line.text));
          break;
        default:
          break;
      }

      pos = line.to + 1;
    }
  }

  return builder.finish();
};

/**
 * Creates a CodeMirror ViewPlugin for logbook typography and syntax highlighting.
 * Pass `{ mode: 'profile' }` to only apply markdown heading styling (e.g. for profile.md).
 */
export function createLogbookSyntaxExtension({ mode = 'logbook' } = {}) {
  const selectionTouchesHeading = (state, classifications) => {
    const sel = state.selection.main;
    const fromLine = state.doc.lineAt(sel.from).number;
    const toLine = state.doc.lineAt(sel.to).number;
    for (let ln = fromLine; ln <= toLine; ln++) {
      if (mode === 'logbook') {
        const kind = classifications[ln - 1]?.kind;
        if (kind === 'session' || kind === 'heading') return true;
      } else if (HEADING_RE.test(state.doc.line(ln).text)) {
        return true;
      }
    }
    return false;
  };

  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.prevDoc = view.state.doc;
        this.prevClassifications = mode === 'logbook' ? getDocClassifications(view.state.doc) : null;
        this.decorations = buildLogbookDecorations(view, mode);
      }
      update(update) {
        if (update.docChanged) {
          if (mode === 'logbook' && this.prevClassifications) {
            let canKeep = true;
            let editLineNum = -1;
            let changeCount = 0;
            update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
              changeCount++;
              if (!canKeep || changeCount > 1) {
                canKeep = false;
                return;
              }
              const lA1 = update.startState.doc.lineAt(fromA);
              const lA2 = update.startState.doc.lineAt(toA);
              if (lA1.number !== lA2.number || inserted.lines > 1) {
                canKeep = false;
                return;
              }
              const prevKind = this.prevClassifications[lA1.number - 1]?.kind;
              if (prevKind === 'frontmatter' || prevKind === 'datesHeader' || prevKind === 'date' || prevKind === 'skip' || prevKind === 'session' || prevKind === 'heading') {
                canKeep = false;
                return;
              }
              editLineNum = lA1.number;
            });

            if (canKeep && changeCount === 1 && editLineNum > 0) {
              const newText = update.state.doc.line(editLineNum).text;
              const trimmed = newText.trim();
              const prevKind = this.prevClassifications[editLineNum - 1]?.kind;
              const staysSimpleSet = prevKind === 'set' && isSetLine(trimmed) && !trimmed.startsWith('---');
              if (staysSimpleSet) {
                docClassificationCache.set(update.state.doc, this.prevClassifications);
                this.prevDoc = update.state.doc;
                this.decorations = buildLogbookDecorations(update.view, mode);
                return;
              }
            }
          }
          this.prevDoc = update.state.doc;
          this.prevClassifications = mode === 'logbook' ? getDocClassifications(update.state.doc) : null;
          this.decorations = buildLogbookDecorations(update.view, mode);
          return;
        }
        if (update.viewportChanged) {
          this.decorations = buildLogbookDecorations(update.view, mode);
          return;
        }
        if (update.selectionSet || update.focusChanged) {
          const classifications = mode === 'logbook' ? getDocClassifications(update.state.doc) : null;
          if (
            selectionTouchesHeading(update.startState, classifications) ||
            selectionTouchesHeading(update.state, classifications)
          ) {
            this.decorations = buildLogbookDecorations(update.view, mode);
          }
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    }
  );
}
