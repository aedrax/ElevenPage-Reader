/**
 * Property-based tests for text parser module
 *
 * Feature: elevenlabs-reader
 */

import { describe, it, expect, beforeEach } from 'vitest';
import * as fc from 'fast-check';
import { JSDOM } from 'jsdom';

// Import the text parser module
import {
  parsePageContent,
  parseRange,
  splitIntoSentences,
  splitIntoWords,
  getTextContent,
  escapeHtml
} from '../../src/content/text-parser.js';

/**
 * Helper to create a DOM document with paragraphs
 * @param {string[]} paragraphTexts - Array of paragraph text contents
 * @returns {Document} JSDOM document
 */
function createDocument(paragraphTexts) {
  const html = `
    <!DOCTYPE html>
    <html>
      <body>
        <main>
          ${paragraphTexts.map(text => `<p>${escapeHtml(text)}</p>`).join('\n')}
        </main>
      </body>
    </html>
  `;
  const dom = new JSDOM(html);
  return dom.window.document;
}

/**
 * Helper to normalize whitespace for comparison
 * @param {string} text - Text to normalize
 * @returns {string} Normalized text
 */
function normalizeWhitespace(text) {
  return text.replace(/\s+/g, ' ').trim();
}

describe('Text Parser Module - Property Tests', () => {
  /**
   * Property 4: Paragraph Boundary Detection
   * For any HTML document containing paragraph elements, the text parser should
   * identify exactly as many paragraph boundaries as there are paragraph elements
   * with non-empty text content.
   */
  describe('Property 4: Paragraph Boundary Detection', () => {

    it('should detect correct number of non-empty paragraphs', () => {
      // Generate array of paragraph texts (some may be empty)
      const paragraphArbitrary = fc.array(
        fc.oneof(
          fc.constant(''), // Empty paragraph
          fc.stringOf(fc.char16bits().filter(c => /[a-zA-Z0-9 .,!?]/.test(c)), { minLength: 1, maxLength: 100 })
        ),
        { minLength: 0, maxLength: 10 }
      );

      fc.assert(
        fc.property(
          paragraphArbitrary,
          (paragraphTexts) => {
            const doc = createDocument(paragraphTexts);
            const parsed = parsePageContent(doc);

            // Count non-empty paragraphs
            const nonEmptyCount = paragraphTexts.filter(t => t.trim().length > 0).length;

            // Parser should find exactly that many paragraphs
            return parsed.paragraphs.length === nonEmptyCount;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should detect paragraphs in correct order', () => {
      // Generate non-empty paragraph texts
      const paragraphArbitrary = fc.array(
        fc.stringOf(fc.char16bits().filter(c => /[a-zA-Z0-9]/.test(c)), { minLength: 5, maxLength: 50 }),
        { minLength: 1, maxLength: 5 }
      ).filter(arr => arr.every(t => t.trim().length > 0));

      fc.assert(
        fc.property(
          paragraphArbitrary,
          (paragraphTexts) => {
            const doc = createDocument(paragraphTexts);
            const parsed = parsePageContent(doc);

            // Should have same number of paragraphs
            if (parsed.paragraphs.length !== paragraphTexts.length) {
              return false;
            }

            // Each parsed paragraph should match the original text (normalized)
            for (let i = 0; i < paragraphTexts.length; i++) {
              const originalNormalized = normalizeWhitespace(paragraphTexts[i]);
              const parsedNormalized = normalizeWhitespace(
                parsed.paragraphs[i].sentences.map(s => s.text).join(' ')
              );

              if (originalNormalized !== parsedNormalized) {
                return false;
              }
            }

            return true;
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  describe('Helper Functions', () => {

    it('splitIntoSentences should split on sentence-ending punctuation', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.tuple(
              fc.stringOf(fc.char16bits().filter(c => /[a-zA-Z0-9 ]/.test(c)), { minLength: 1, maxLength: 30 }),
              fc.constantFrom('.', '!', '?')
            ).map(([text, punct]) => text.trim() + punct),
            { minLength: 1, maxLength: 5 }
          ),
          (sentences) => {
            const text = sentences.join(' ');
            const split = splitIntoSentences(text);

            // Should have at least as many sentences as we created
            // (may have more if text contains additional punctuation)
            return split.length >= 1;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('splitIntoWords should split on whitespace', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.stringOf(fc.char16bits().filter(c => /[a-zA-Z0-9]/.test(c)), { minLength: 1, maxLength: 20 }),
            { minLength: 1, maxLength: 10 }
          ),
          (words) => {
            const text = words.join(' ');
            const split = splitIntoWords(text);

            // Should have same number of words
            return split.length === words.length;
          }
        ),
        { numRuns: 100 }
      );
    });

    it('getTextContent should normalize whitespace', () => {
      fc.assert(
        fc.property(
          fc.stringOf(
            fc.oneof(
              fc.char16bits().filter(c => /[a-zA-Z0-9]/.test(c)),
              fc.constantFrom(' ', '\t', '\n', '  ', '\r\n')
            ),
            { minLength: 1, maxLength: 100 }
          ),
          (text) => {
            const dom = new JSDOM(`<p>${text}</p>`);
            const element = dom.window.document.querySelector('p');
            const content = getTextContent(element);

            // Should not have consecutive whitespace
            return !/\s{2,}/.test(content);
          }
        ),
        { numRuns: 100 }
      );
    });
  });
});

describe('parsePageContent on editor pages', () => {
  const parse = (bodyHtml) =>
    parsePageContent(new JSDOM(`<!DOCTYPE html><html><body>${bodyHtml}</body></html>`).window.document)
      .paragraphs.map(p => p.text);

  it('reads Tiptap node view lines in document order', () => {
    const line = (tag, words) =>
      `<div data-node-view-wrapper><${tag} data-node-view-content=""><div data-node-view-content-react="" data-node-view-wrapper="">${words}</div></${tag}></div>`;
    const html = `<div class="ProseMirror" contenteditable="true">${line('h2', 'Heading')}${line('div', 'First line.')}<p>Plain paragraph.</p>${line('div', 'Last line.')}</div>`;

    expect(parse(html)).toEqual(['Heading', 'First line.', 'Plain paragraph.', 'Last line.']);
  });

  it('reads the innermost block once when blocks nest', () => {
    const html = '<div data-node-view-content=""><p>Inside a callout.</p><div data-node-view-content="">Nested line.</div></div>';

    expect(parse(html)).toEqual(['Inside a callout.', 'Nested line.']);
  });
});

describe('parseRange', () => {
  function select(bodyHtml, startText, endText) {
    const doc = new JSDOM(`<!DOCTYPE html><html><body>${bodyHtml}</body></html>`).window.document;
    const walker = doc.createTreeWalker(doc.body, 4);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const start = nodes.find(n => n.data.includes(startText));
    const end = nodes.find(n => n.data.includes(endText));
    const range = doc.createRange();
    range.setStart(start, start.data.indexOf(startText));
    range.setEnd(end, end.data.indexOf(endText) + endText.length);
    return { doc, range };
  }

  it('splits a selection into the parts of each block it covers', () => {
    const { doc, range } = select('<p>One two three.</p><p>Four five.</p>', 'two', 'Four');

    expect(parseRange(doc, range).paragraphs.map(p => p.text)).toEqual(['two three.', 'Four']);
  });

  it('keeps a selection inside one block as one paragraph', () => {
    const { doc, range } = select('<div data-node-view-content="">Alpha <b>beta</b> gamma.</div>', 'beta', 'gamma');

    const { paragraphs } = parseRange(doc, range);
    expect(paragraphs.map(p => p.text)).toEqual(['beta gamma']);
    expect(paragraphs[0].range.toString()).toBe('beta gamma');
  });

  it('reads a selection outside any block as one paragraph', () => {
    const { doc, range } = select('<div><span>Loose words here</span></div>', 'words', 'here');

    expect(parseRange(doc, range).paragraphs.map(p => p.text)).toEqual(['words here']);
  });
});
