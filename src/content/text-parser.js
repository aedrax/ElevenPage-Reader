// ElevenPage Reader - Text Parser
// Extracts and prepares text content for TTS and highlighting

/**
 * Parsed content structure
 * @typedef {Object} ParsedContent
 * @property {Paragraph[]} paragraphs - Array of parsed paragraphs
 */

/**
 * Paragraph structure
 * @typedef {Object} Paragraph
 * @property {HTMLElement} element - The paragraph DOM element
 * @property {Range} range - The live range of page text this paragraph reads
 * @property {string} text - Normalized text the sentence offsets refer to
 * @property {Sentence[]} sentences - Array of sentences in the paragraph
 */

/**
 * Sentence structure
 * @typedef {Object} Sentence
 * @property {string} text - The sentence text
 * @property {Word[]} words - Array of words in the sentence
 * @property {number} startIndex - Character start index in paragraph
 * @property {number} endIndex - Character end index in paragraph
 */

/**
 * Word structure
 * @typedef {Object} Word
 * @property {string} text - The word text
 * @property {number} charStartIndex - Character start index in sentence
 * @property {number} charEndIndex - Character end index in sentence
 */

/**
 * Blocks read as paragraphs: plain <p>, and Tiptap/ProseMirror node view
 * lines, which render as <div data-node-view-content> (as in Shipyard)
 */
const BLOCK_SELECTOR = 'p, [data-node-view-content]';

/**
 * Elements to exclude from parsing
 */
const EXCLUDED_SELECTORS = [
  'script',
  'style',
  'noscript',
  'nav',
  'header',
  'footer',
  'aside',
  '.sidebar',
  '.navigation',
  '.menu',
  '.comments',
  '.advertisement',
  '.ad'
];

/**
 * Splits text into sentences using common sentence-ending punctuation
 * @param {string} text - Text to split into sentences
 * @returns {string[]} Array of sentences
 */
function splitIntoSentences(text) {
  if (!text || typeof text !== 'string') {
    return [];
  }

  // Match sentences ending with . ! ? followed by space or end of string
  // Also handles abbreviations and decimal numbers somewhat
  const sentenceRegex = /[^.!?]*[.!?]+(?:\s|$)|[^.!?]+$/g;
  const matches = text.match(sentenceRegex);

  if (!matches) {
    return text.trim() ? [text.trim()] : [];
  }

  return matches
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

/**
 * Splits text into words
 * @param {string} text - Text to split into words
 * @returns {string[]} Array of words
 */
function splitIntoWords(text) {
  if (!text || typeof text !== 'string') {
    return [];
  }

  // Split on whitespace, keeping punctuation attached to words
  return text.split(/\s+/).filter(w => w.length > 0);
}

/**
 * Checks if an element should be excluded from parsing
 * @param {HTMLElement} element - Element to check
 * @returns {boolean} True if element should be excluded
 */
function shouldExcludeElement(element) {
  if (!element || !element.tagName) {
    return true;
  }

  // Check if element matches any excluded selector
  for (const selector of EXCLUDED_SELECTORS) {
    try {
      if (element.matches(selector) || element.closest(selector)) {
        return true;
      }
    } catch (e) {
      // Invalid selector, skip
    }
  }

  return false;
}

/**
 * Text that should not be read aloud: KaTeX visual duplicates, icons,
 * screen-reader-only text, and Gemini footnote markers
 */
const HIDDEN_SELECTOR = [
  '[aria-hidden="true"]',
  '.cdk-visually-hidden',
  '.sr-only',
  '.visually-hidden',
  'sup.superscript'
].join(', ');

const TEXT_NODE = 3;
const SHOW_TEXT = 4;
const START_TO_START = 0;
const END_TO_END = 2;

/**
 * Creates a live range covering all content of an element
 * @param {HTMLElement} element
 * @returns {Range}
 */
function rangeForElement(element) {
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  return range;
}

/**
 * Reads the text inside a range, collapsing whitespace, and records where
 * each character of that text lives in the DOM. Highlighting uses the
 * positions to build ranges without modifying the page.
 * @param {Range} range
 * @returns {{text: string, positions: Array<{node: Text, offset: number}>}}
 */
function buildTextIndex(range) {
  const root = range.commonAncestorContainer;
  const nodes = [];
  if (root.nodeType === TEXT_NODE) {
    nodes.push(root);
  } else {
    const walker = root.ownerDocument.createTreeWalker(root, SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode);
  }

  const chars = [];
  const positions = [];
  let pendingSpace = null;

  for (const node of nodes) {
    if (!range.intersectsNode(node)) continue;
    const hidden = node.parentElement && node.parentElement.closest(HIDDEN_SELECTOR);
    if (hidden && root.contains(hidden)) continue;

    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.data.length;
    for (let i = start; i < end; i++) {
      const ch = node.data[i];
      if (/\s/.test(ch)) {
        if (chars.length > 0 && !pendingSpace) pendingSpace = { node, offset: i };
        continue;
      }
      if (pendingSpace) {
        chars.push(' ');
        positions.push(pendingSpace);
        pendingSpace = null;
      }
      chars.push(ch);
      positions.push({ node, offset: i });
    }
  }

  return { text: chars.join(''), positions };
}

/**
 * Builds a DOM range for characters [start, end) of an indexed text
 * @param {{positions: Array<{node: Text, offset: number}>}} index
 * @param {number} start
 * @param {number} end
 * @returns {Range|null}
 */
function rangeFromIndex(index, start, end) {
  if (start < 0 || end > index.positions.length || start >= end) {
    return null;
  }
  const first = index.positions[start];
  const last = index.positions[end - 1];
  const range = first.node.ownerDocument.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}

/**
 * Gets the text content of an element, normalized
 * Filters out aria-hidden elements (like KaTeX math duplicates) and visually hidden elements
 * @param {HTMLElement} element - Element to get text from
 * @returns {string} Normalized text content
 */
function getTextContent(element) {
  if (!element) {
    return '';
  }
  return buildTextIndex(rangeForElement(element)).text;
}

/**
 * Parses page content and extracts paragraphs
 * @param {Document} [doc=document] - Document to parse (defaults to current document)
 * @returns {ParsedContent} Parsed content with paragraphs
 */
function parsePageContent(doc = document) {
  const paragraphs = innermostBlocks(doc)
    .filter(element => !shouldExcludeElement(element))
    .map(element => makeParagraph(element, rangeForElement(element)))
    .filter(Boolean);

  return { paragraphs };
}

/**
 * Parses the text inside a range, such as the user's selection, into one
 * paragraph per block it covers, each clipped to the range
 * @param {Document} doc
 * @param {Range} range
 * @returns {ParsedContent}
 */
function parseRange(doc, range) {
  const blocks = innermostBlocks(doc).filter(element => range.intersectsNode(element));

  if (blocks.length === 0) {
    const container = range.commonAncestorContainer;
    const element = container.nodeType === TEXT_NODE ? container.parentElement : container;
    const paragraph = makeParagraph(element, range.cloneRange());
    return { paragraphs: paragraph ? [paragraph] : [] };
  }

  const paragraphs = blocks.map(element => {
    const clipped = rangeForElement(element);
    if (range.compareBoundaryPoints(START_TO_START, clipped) > 0) {
      clipped.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(END_TO_END, clipped) < 0) {
      clipped.setEnd(range.endContainer, range.endOffset);
    }
    return makeParagraph(element, clipped);
  }).filter(Boolean);

  return { paragraphs };
}

/**
 * Blocks in document order, skipping any block that contains another so
 * nested blocks are not read twice. Document order keeps paragraph indices
 * correct for the auto-continue and skip features.
 * @param {Document} doc
 * @returns {HTMLElement[]}
 */
function innermostBlocks(doc) {
  return [...doc.querySelectorAll(BLOCK_SELECTOR)]
    .filter(element => !element.querySelector(BLOCK_SELECTOR));
}

/**
 * @param {HTMLElement} element
 * @param {Range} range
 * @returns {Paragraph|null} null when the range holds no readable text
 */
function makeParagraph(element, range) {
  const { text } = buildTextIndex(range);
  if (!text) {
    return null;
  }
  return { element, range, text, sentences: parseSentences(text) };
}

/**
 * Parses text into sentence structures
 * @param {string} text - Text to parse
 * @returns {Sentence[]} Array of sentence structures
 */
function parseSentences(text) {
  const sentenceTexts = splitIntoSentences(text);
  const sentences = [];
  let charIndex = 0;

  for (const sentenceText of sentenceTexts) {
    const startIndex = text.indexOf(sentenceText, charIndex);
    const endIndex = startIndex + sentenceText.length;

    const words = parseWords(sentenceText);

    sentences.push({
      text: sentenceText,
      words,
      startIndex: startIndex >= 0 ? startIndex : charIndex,
      endIndex: startIndex >= 0 ? endIndex : charIndex + sentenceText.length
    });

    charIndex = endIndex;
  }

  return sentences;
}

/**
 * Parses text into word structures
 * @param {string} text - Text to parse
 * @returns {Word[]} Array of word structures
 */
function parseWords(text) {
  const wordTexts = splitIntoWords(text);
  const words = [];
  let charIndex = 0;

  for (const wordText of wordTexts) {
    const startIndex = text.indexOf(wordText, charIndex);
    const endIndex = startIndex + wordText.length;

    words.push({
      text: wordText,
      charStartIndex: startIndex >= 0 ? startIndex : charIndex,
      charEndIndex: startIndex >= 0 ? endIndex : charIndex + wordText.length
    });

    charIndex = endIndex;
  }

  return words;
}

/**
 * Escapes HTML special characters
 * @param {string} text - Text to escape
 * @returns {string} Escaped text
 */
function escapeHtml(text) {
  const div = typeof document !== 'undefined' ? document.createElement('div') : null;
  if (div) {
    div.textContent = text;
    return div.innerHTML;
  }
  // Fallback for non-browser environments
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Gets the full text of all paragraphs for TTS
 * @param {ParsedContent} parsedContent - Parsed content
 * @returns {string} Full text content
 */
function getFullText(parsedContent) {
  if (!parsedContent || !parsedContent.paragraphs) {
    return '';
  }

  return parsedContent.paragraphs
    .map(p => p.sentences.map(s => s.text).join(' '))
    .join('\n\n');
}

/**
 * Gets text for a specific paragraph
 * @param {Paragraph} paragraph - Paragraph to get text from
 * @returns {string} Paragraph text
 */
function getParagraphText(paragraph) {
  if (!paragraph || !paragraph.sentences) {
    return '';
  }

  return paragraph.sentences.map(s => s.text).join(' ');
}

// Export for use in other modules
export {
  parsePageContent,
  parseRange,
  buildTextIndex,
  rangeFromIndex,
  rangeForElement,
  getFullText,
  getParagraphText,
  splitIntoSentences,
  splitIntoWords,
  getTextContent,
  escapeHtml
};
