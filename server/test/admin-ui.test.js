const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('admin-ui HTML uses token placeholder and avoids inline event handlers', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/admin-ui/index.html'), 'utf8');
  assert.ok(html.includes('__AD_ADMIN_TOKEN_JSON__'));
  assert.equal(/\bon(click|change|input|submit)=/i.test(html), false);
  assert.equal(/https?:\/\//i.test(html), false);
});

test('admin-ui JS avoids hardcoded /api/assets?dir=item and 1s full-DOM polling', () => {
  const jsDir = path.join(__dirname, '../src/admin-ui/js');
  const files = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js'));
  for (const file of files) {
    const src = fs.readFileSync(path.join(jsDir, file), 'utf8');
    assert.equal(src.includes('/api/assets?dir=item'), false, `${file} should not hardcode dir=item`);
    assert.equal(/setInterval\([^)]*refreshLight[^)]*,\s*1000\)/.test(src), false, `${file} should not 1s poll`);
  }
});
