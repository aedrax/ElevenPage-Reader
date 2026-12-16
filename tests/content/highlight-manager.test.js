/**
 * Tests for the highlight manager. Highlights are CSS Custom Highlight API
 * ranges, so the page DOM must stay byte-for-byte unchanged while reading.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import { JSDOM } from 'jsdom';

import {
  HighlightManager,
  SENTENCE_HIGHLIGHT_NAME,
  WORD_HIGHLIGHT_NAME
} from '../../src/content/highlight-manager.js';
import { parsePageContent, escapeHtml } from '../../src/content/text-parser.js';

class FakeHighlight {
  constructor(...ranges) {
    this.ranges = ranges;
  }
}

function setup(bodyHtml) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body><main>${bodyHtml}</main></body></html>`);
  global.document = dom.window.document;
  global.window = dom.window;
  global.Highlight = FakeHighlight;
  global.CSS = { highlights: new Map() };
  const parsedContent = parsePageContent(dom.window.document);
  const highlightManager = new HighlightManager();
  highlightManager.setParsedContent(parsedContent);
  return { document: dom.window.document, parsedContent, highlightManager };
}

const highlighted = (name) => {
  const entry = CSS.highlights.get(name);
  return entry ? entry.ranges.map(r => r.toString()) : [];
};

describe('HighlightManager', () => {
  beforeEach(() => {
    delete global.CSS;
    delete global.Highlight;
  });

  it('highlights a word inside inline markup without changing the page', () => {
    const { document, highlightManager } = setup('<p>Hello <b>bold</b> world. Next one.</p>');
    const before = document.body.innerHTML;

    highlightManager.highlightWord(0, 0, 1);

    expect(highlighted(WORD_HIGHLIGHT_NAME)).toEqual(['bold']);
    expect(highlighted(SENTENCE_HIGHLIGHT_NAME)).toEqual(['Hello bold world.']);
    expect(document.body.innerHTML).toBe(before);
  });

  it('keeps exactly one word and one sentence highlighted', () => {
    const { highlightManager } = setup('<p>One two. Three four.</p>');

    highlightManager.highlightWord(0, 0, 0);
    highlightManager.highlightWord(0, 1, 1);

    expect(highlighted(WORD_HIGHLIGHT_NAME)).toEqual(['four.']);
    expect(highlighted(SENTENCE_HIGHLIGHT_NAME)).toEqual(['Three four.']);
  });

  it('highlights a word split across text nodes', () => {
    const { highlightManager } = setup('<p>foo<i>bar</i> baz</p>');

    highlightManager.highlightWord(0, 0, 0);

    expect(highlighted(WORD_HIGHLIGHT_NAME)).toEqual(['foobar']);
  });

  it('skips aria-hidden text and collapses whitespace', () => {
    const { highlightManager } = setup('<p>  Read\n  <span aria-hidden="true">skip</span>this   now. </p>');

    highlightManager.highlightWord(0, 0, 2);

    expect(highlighted(WORD_HIGHLIGHT_NAME)).toEqual(['now.']);
  });

  it('clears highlights and resets state', () => {
    const { document, highlightManager } = setup('<p>One two.</p>');
    const before = document.body.innerHTML;

    highlightManager.highlightWord(0, 0, 1);
    highlightManager.clearHighlights();

    expect(CSS.highlights.size).toBe(0);
    expect(highlightManager.getCurrentState()).toEqual({ paragraphIndex: -1, sentenceIndex: -1, wordIndex: -1 });
    expect(document.body.innerHTML).toBe(before);
  });

  it('does nothing when the browser has no Highlight API', () => {
    const { document, highlightManager } = setup('<p>One two.</p>');
    delete global.CSS;
    const before = document.body.innerHTML;

    highlightManager.highlightWord(0, 0, 1);

    expect(highlightManager.getCurrentState()).toEqual({ paragraphIndex: 0, sentenceIndex: 0, wordIndex: 1 });
    expect(document.body.innerHTML).toBe(before);
  });

  it('every word range covers exactly that word', () => {
    const word = fc.stringOf(fc.constantFrom(...'abcXYZ019'), { minLength: 1, maxLength: 8 });
    const sentence = fc.array(word, { minLength: 1, maxLength: 6 }).map(ws => ws.join(' ') + '.');
    fc.assert(
      fc.property(fc.array(sentence, { minLength: 1, maxLength: 4 }), fc.boolean(), (sentences, wrapFirst) => {
        const text = sentences.join(' ');
        const html = wrapFirst
          ? `<p><em>${escapeHtml(text.slice(0, 3))}</em>${escapeHtml(text.slice(3))}</p>`
          : `<p>${escapeHtml(text)}</p>`;
        const { parsedContent, highlightManager } = setup(html);
        parsedContent.paragraphs[0].sentences.forEach((s, sIdx) => {
          s.words.forEach((w, wIdx) => {
            highlightManager.highlightWord(0, sIdx, wIdx);
            expect(highlighted(WORD_HIGHLIGHT_NAME)).toEqual([w.text]);
          });
        });
      }),
      { numRuns: 50 }
    );
  });

  it('maps an audio timestamp to the spoken word', () => {
    const { highlightManager } = setup('<p>Alpha beta.</p>');
    const characters = [...'Alpha beta.'];
    const alignment = {
      characters,
      character_start_times_seconds: characters.map((_, i) => i * 0.1),
      character_end_times_seconds: characters.map((_, i) => (i + 1) * 0.1)
    };

    highlightManager.updateFromTimestamp(0.75, alignment, 0);

    expect(highlighted(WORD_HIGHLIGHT_NAME)).toEqual(['beta.']);
  });
});
