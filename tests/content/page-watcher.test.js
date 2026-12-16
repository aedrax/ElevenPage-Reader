import { describe, it, expect, vi, afterEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { watchPageChanges, sameParagraphs } from '../../src/content/page-watcher.js';

const wait = (ms) => new Promise(r => setTimeout(r, ms));

function page(bodyHtml) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${bodyHtml}</body></html>`);
  global.MutationObserver = dom.window.MutationObserver;
  return dom.window.document;
}

describe('watchPageChanges', () => {
  let stop;
  afterEach(() => stop && stop());

  it('calls back once after a burst of page changes settles', async () => {
    const doc = page('<main></main>');
    const onChange = vi.fn();
    stop = watchPageChanges(doc, onChange, 20);

    for (let i = 0; i < 3; i++) doc.querySelector('main').append(doc.createElement('p'));
    await wait(60);

    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('ignores changes inside the extension\'s own elements', async () => {
    const doc = page('<div class="elevenlabs-floating-player"><button></button></div>');
    const onChange = vi.fn();
    stop = watchPageChanges(doc, onChange, 20);

    doc.querySelector('button').innerHTML = '<svg></svg>';
    const button = doc.createElement('button');
    button.className = 'elevenlabs-paragraph-button';
    doc.body.append(button);
    await wait(60);

    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('sameParagraphs', () => {
  const para = (element, text) => ({ element, text });

  it('is true only for the same elements with the same text', () => {
    const a = {}, b = {};
    expect(sameParagraphs({ paragraphs: [para(a, 'x'), para(b, 'y')] }, { paragraphs: [para(a, 'x'), para(b, 'y')] })).toBe(true);
    expect(sameParagraphs({ paragraphs: [para(a, 'x')] }, { paragraphs: [para(a, 'changed')] })).toBe(false);
    expect(sameParagraphs({ paragraphs: [para(a, 'x')] }, { paragraphs: [para(b, 'x')] })).toBe(false);
    expect(sameParagraphs({ paragraphs: [para(a, 'x')] }, null)).toBe(false);
  });
});
