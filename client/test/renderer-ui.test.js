const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('client renderer HTML sandboxes html-layer iframes and uses classic scripts for file:// safety', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  assert.ok(html.includes('id="standby-stage"'));
  assert.ok(html.includes('id="ops-overlay"'));
  assert.equal(/type=["']module["']/i.test(html), false, 'file:// Electron renderer must not use ES module scripts');
  const iframes = html.match(/<iframe\b[^>]*>/gi) || [];
  assert.ok(iframes.length >= 2);
  for (const tag of iframes) {
    assert.ok(tag.includes('sandbox="allow-scripts"'), `iframe missing sandbox: ${tag}`);
  }
});
