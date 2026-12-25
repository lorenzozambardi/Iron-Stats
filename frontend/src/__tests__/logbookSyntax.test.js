import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import {
  LOGBOOK_SYNTAX_CLASSES as C,
  findCommentStart,
  classifyLogbookLines,
  tokenizeExerciseLine,
  tokenizeSetLine,
  tokenizeSkipLine,
  tokenizeDateLine,
  tokenizeOverrideLine,
  buildLogbookDecorations,
  createLogbookSyntaxExtension,
} from '../components/logbookSyntax';

const sliceTokens = (text, tokens) =>
  tokens.map((t) => ({ text: text.slice(t.from, t.to), className: t.className }));

const assertOrderedNonOverlapping = (text, tokens) => {
  for (let i = 0; i < tokens.length; i++) {
    expect(tokens[i].from).toBeGreaterThanOrEqual(0);
    expect(tokens[i].to).toBeLessThanOrEqual(text.length);
    expect(tokens[i].from).toBeLessThan(tokens[i].to);
    if (i > 0) {
      expect(tokens[i].from).toBeGreaterThanOrEqual(tokens[i - 1].to);
    }
  }
};

describe('logbookSyntax', () => {
  describe('findCommentStart', () => {
    it('detects leading and inline comments while ignoring rules', () => {
      expect(findCommentStart('-- a comment')).toBe(0);
      expect(findCommentStart('  -- indented')).toBe(2);
      expect(findCommentStart('120.. 10 -- note')).toBe(9);
      expect(findCommentStart('120.. 10--note', { allowInlineWithoutSpace: true })).toBe(8);
      expect(findCommentStart('120.. 10--note', { allowInlineWithoutSpace: false })).toBe(-1);
      expect(findCommentStart('---')).toBe(-1);
      expect(findCommentStart('--- ---')).toBe(-1);
      expect(findCommentStart('--- note')).toBe(0);
    });
  });

  describe('classifyLogbookLines', () => {
    it('classifies all logbook line kinds accurately', () => {
      const lines = [
        '---',
        'title: My Program',
        '---',
        'override: Lat Machine | fatigue=4',
        '# 1',
        'Dates:',
        '05-01-2026',
        '-',
        '',
        '## Notes',
        '-- full line comment',
        '---',
        '-',
        'key: value',
        'Cable Cupping | 1\'30" | 1-1-2-0, unilat. DX prima, RIR 2-3',
        '120.. 11+3, 110.. 10+3',
        '12-01-2026',
      ];

      const classified = classifyLogbookLines(lines);
      expect(classified.map((c) => c.kind)).toEqual([
        'frontmatter',
        'frontmatter',
        'frontmatter',
        'override',
        'session',
        'datesHeader',
        'date',
        'date',
        'blank',
        'heading',
        'comment',
        'neutral',
        'neutral',
        'neutral',
        'exercise',
        'set',
        'date',
      ]);
      expect(classified[4].hashEnd).toBe(2);
      expect(classified[9].hashEnd).toBe(3);
    });

    it('keeps date placeholder "-" valid only inside Dates: block', () => {
      const lines = ['Dates:', '-', '', '12-01-2026', 'Lat Machine', '-'];
      expect(classifyLogbookLines(lines).map((c) => c.kind)).toEqual([
        'datesHeader',
        'date',
        'blank',
        'date',
        'exercise',
        'neutral',
      ]);
    });

    it('classifies skip lines and commented date lines cleanly', () => {
      const lines = [
        '# 5',
        'Dates:',
        '12-12-2026',
        '18-12-2026 -- nota',
        'skip -- chiusura Natale',
        '',
        'RDL | 3\'',
        '160.. 6',
        'skip -- scarico',
      ];
      expect(classifyLogbookLines(lines).map((c) => c.kind)).toEqual([
        'session',
        'datesHeader',
        'date',
        'date',
        'skip',
        'blank',
        'exercise',
        'set',
        'skip',
      ]);
      expect(sliceTokens('skip -- chiusura Natale', tokenizeSkipLine('skip -- chiusura Natale'))).toEqual([
        { text: 'skip', className: C.skipToken },
        { text: '-- chiusura Natale', className: C.comment },
      ]);
      expect(sliceTokens('18-12-2026 -- nota', tokenizeDateLine('18-12-2026 -- nota'))).toEqual([
        { text: '-- nota', className: C.comment },
      ]);
    });
  });

  describe('tokenizeExerciseLine', () => {
    it('highlights exercise name, gray pipe separators, secondary rest time, tempo, and meta', () => {
      const line = 'Cable Cupping | 1\'30" | 1-1-2-0, unilat. DX prima, RIR 2-3 ';
      const tokens = tokenizeExerciseLine(line);
      assertOrderedNonOverlapping(line, tokens);

      expect(sliceTokens(line, tokens)).toEqual([
        { text: 'Cable Cupping', className: C.exerciseName },
        { text: '|', className: C.separator },
        { text: '1\'30"', className: C.exerciseRest },
        { text: '|', className: C.separator },
        { text: '1-1-2-0', className: C.exerciseTempo },
        { text: ', unilat. DX prima, RIR 2-3', className: C.exerciseMeta },
      ]);
    });

    it('finds rest time in fallback column and supports trailing comments', () => {
      const line = 'Lat Machine | | 90" | slow ecc -- keep chest up';
      const tokens = tokenizeExerciseLine(line);
      assertOrderedNonOverlapping(line, tokens);

      expect(sliceTokens(line, tokens)).toEqual([
        { text: 'Lat Machine', className: C.exerciseName },
        { text: '|', className: C.separator },
        { text: '|', className: C.separator },
        { text: '90"', className: C.exerciseRest },
        { text: '|', className: C.separator },
        { text: 'slow ecc', className: C.exerciseMeta },
        { text: '-- keep chest up', className: C.comment },
      ]);
    });

    it('handles exercise names without pipes or rest', () => {
      const line = 'Chin-Ups | max';
      const tokens = tokenizeExerciseLine(line);
      assertOrderedNonOverlapping(line, tokens);
      expect(sliceTokens(line, tokens)).toEqual([
        { text: 'Chin-Ups', className: C.exerciseName },
        { text: '|', className: C.separator },
        { text: 'max', className: C.exerciseMeta },
      ]);
    });
  });

  describe('tokenizeSetLine', () => {
    it('highlights weights, separators, reps, and partials coherently', () => {
      const line = '120.. 11+3, 110.. 10+3';
      const tokens = tokenizeSetLine(line);
      assertOrderedNonOverlapping(line, tokens);

      expect(sliceTokens(line, tokens)).toEqual([
        { text: '120', className: C.setWeight },
        { text: '..', className: C.separator },
        { text: '11', className: C.setReps },
        { text: '+3', className: C.setPartial },
        { text: ',', className: C.separator },
        { text: '110', className: C.setWeight },
        { text: '..', className: C.separator },
        { text: '10', className: C.setReps },
        { text: '+3', className: C.setPartial },
      ]);
    });

    it('handles dropsets, assisted reps, RPE, old prefix, decimals, and trailing comments', () => {
      const dropset = '60/45/35.. 11/7/8 -- hard drop';
      const dsTokens = tokenizeSetLine(dropset);
      assertOrderedNonOverlapping(dropset, dsTokens);
      expect(sliceTokens(dropset, dsTokens)).toEqual([
        { text: '60', className: C.setWeight },
        { text: '/', className: C.setDropsetSep },
        { text: '45', className: C.setWeight },
        { text: '/', className: C.setDropsetSep },
        { text: '35', className: C.setWeight },
        { text: '..', className: C.separator },
        { text: '11', className: C.setReps },
        { text: '/', className: C.setDropsetSep },
        { text: '7', className: C.setReps },
        { text: '/', className: C.setDropsetSep },
        { text: '8', className: C.setReps },
        { text: '-- hard drop', className: C.comment },
      ]);

      const full = 'old 22.5.. 10(2)+3@8.5, -10.. 8';
      const fullTokens = tokenizeSetLine(full);
      assertOrderedNonOverlapping(full, fullTokens);
      expect(sliceTokens(full, fullTokens)).toEqual([
        { text: 'old', className: C.setOld },
        { text: '22.5', className: C.setWeight },
        { text: '..', className: C.separator },
        { text: '10', className: C.setReps },
        { text: '(2)', className: C.setAssisted },
        { text: '+3', className: C.setPartial },
        { text: '@8.5', className: C.setRpe },
        { text: ',', className: C.separator },
        { text: '-10', className: C.setWeight },
        { text: '..', className: C.separator },
        { text: '8', className: C.setReps },
      ]);
    });

    it('handles sequential multi-loads and carry-forward loads', () => {
      const seq = '35..30.. 5, 7';
      const seqTokens = tokenizeSetLine(seq);
      assertOrderedNonOverlapping(seq, seqTokens);
      expect(sliceTokens(seq, seqTokens)).toEqual([
        { text: '35', className: C.setWeight },
        { text: '..', className: C.separator },
        { text: '30', className: C.setWeight },
        { text: '..', className: C.separator },
        { text: '5', className: C.setReps },
        { text: ',', className: C.separator },
        { text: '7', className: C.setReps },
      ]);

      const cf = '85..';
      const cfTokens = tokenizeSetLine(cf);
      assertOrderedNonOverlapping(cf, cfTokens);
      expect(sliceTokens(cf, cfTokens)).toEqual([
        { text: '85', className: C.setWeight },
        { text: '..', className: C.separator },
      ]);
    });
  });

  describe('tokenizeOverrideLine', () => {
    it('highlights override key and pipe separators', () => {
      const line = 'override: Lat Machine | fatigue=4 | is_isolation=false';
      const tokens = tokenizeOverrideLine(line);
      assertOrderedNonOverlapping(line, tokens);
      expect(sliceTokens(line, tokens)).toEqual([
        { text: 'override:', className: C.overrideKey },
        { text: '|', className: C.separator },
        { text: '|', className: C.separator },
      ]);
    });
  });

  describe('buildLogbookDecorations & createLogbookSyntaxExtension', () => {
    const collectDecorations = (doc, { mode = 'logbook', hasFocus = false, anchor = 0 } = {}) => {
      const state = EditorState.create({ doc, selection: { anchor } });
      const view = { state, hasFocus, visibleRanges: [{ from: 0, to: doc.length }] };
      const set = buildLogbookDecorations(view, mode);
      const out = [];
      set.between(0, doc.length, (from, to, value) => {
        out.push({ from, to, text: doc.slice(from, to), spec: value.spec });
      });
      return out;
    };

    it('builds ordered RangeSet decorations for full logbook docs', () => {
      const doc = [
        '# 1',
        'Dates:',
        '05-01-2026',
        '',
        'Cable Cupping | 1\'30" | 1-1-2-0, unilat. DX prima, RIR 2-3',
        '120.. 11+3, 110.. 10+3 -- strong',
        '-- standalone comment',
      ].join('\n');

      const unfocused = collectDecorations(doc, { hasFocus: false });
      expect(unfocused.some((d) => d.spec.class === C.sessionLine && d.from === 0)).toBe(true);
      expect(unfocused.some((d) => d.from === 0 && d.to === 2 && !d.spec.class)).toBe(true);
      expect(unfocused.some((d) => d.spec.class === C.datesHeaderLine)).toBe(true);
      expect(unfocused.some((d) => d.spec.class === C.dateLine)).toBe(true);
      expect(unfocused.some((d) => d.spec.class === C.exerciseLine)).toBe(true);
      expect(unfocused.some((d) => d.spec.class === C.exerciseRest && d.text === '1\'30"')).toBe(true);
      expect(unfocused.some((d) => d.spec.class === C.setWeight && d.text === '120')).toBe(true);
      expect(unfocused.some((d) => d.spec.class === C.setPartial && d.text === '+3')).toBe(true);
      expect(unfocused.some((d) => d.spec.class === C.comment && d.text === '-- strong')).toBe(true);
      expect(unfocused.some((d) => d.spec.class === C.commentLine)).toBe(true);

      // When focused on `# 1`, session size stays applied and `# ` is colored muted instead of hidden
      const focused = collectDecorations(doc, { hasFocus: true, anchor: 2 });
      expect(focused.some((d) => d.spec.class === C.sessionLine && d.from === 0)).toBe(true);
      expect(focused.some((d) => d.spec.class === C.hashPrefix && d.from === 0 && d.to === 2)).toBe(true);
    });

    it('restricts profile mode strictly to markdown headings', () => {
      const doc = '# 1\nweight\n71.5 , 20-11-2026\nDates:';
      const decos = collectDecorations(doc, { mode: 'profile', hasFocus: false });
      expect(decos.some((d) => d.spec.class === C.sessionLine)).toBe(true);
      expect(decos.some((d) => d.spec.class === C.exerciseLine)).toBe(false);
      expect(decos.some((d) => d.spec.class === C.setLine)).toBe(false);
      expect(decos.some((d) => d.spec.class === C.datesHeaderLine)).toBe(false);
    });

    it('handles split visibleRanges landing on the same line without crashing', () => {
      const doc = '# 1\nCable Cupping | 1\'30" | 1-1-2-0\n120.. 11+3, 110.. 10+3';
      const state = EditorState.create({ doc });
      const view = {
        state,
        hasFocus: false,
        visibleRanges: [
          { from: 0, to: 10 },
          { from: 12, to: doc.length },
        ],
      };
      const set = buildLogbookDecorations(view, 'logbook');
      expect(set.size).toBeGreaterThan(0);
    });

    it('creates valid CodeMirror extensions for logbook and profile modes', () => {
      expect(createLogbookSyntaxExtension({ mode: 'logbook' })).toBeDefined();
      expect(createLogbookSyntaxExtension({ mode: 'profile' })).toBeDefined();
    });
  });
});
