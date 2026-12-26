const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const createAssetCatalog = require('../src/backend/services/asset-catalog');

test('asset catalog classifies media types and sanitizes traversal segments', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'screenhub-assets-'));
  try {
    const catalog = createAssetCatalog({
      mediaRoot: tempRoot,
      createAbsoluteUrl: (_m, base, file) => `${base}/${file}`,
    });

    assert.equal(catalog.getMediaType('promo.mp4'), 'video');
    assert.equal(catalog.getMediaType('banner.PNG'), 'image');
    assert.equal(catalog.getMediaType('notice.html'), 'text');
    assert.equal(catalog.getMediaType('archive.zip'), 'file');

    assert.equal(catalog.normalizeAssetDirectory('../secrets/../../promo'), 'secrets/promo');
    assert.equal(catalog.normalizeAssetRelativePath('../../evil\\video:1.mp4'), 'evil/video_1.mp4');

    const storedPath = catalog.buildAssetStoragePath('poster.png', 'campaign/poster.png', '');
    assert.equal(storedPath, 'campaign/poster.png');

    fs.mkdirSync(path.join(tempRoot, 'campaign'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'campaign', 'poster.png'), 'png-bytes');

    const uniqueSecond = catalog.buildAssetStoragePath('poster.png', 'campaign/poster.png', '');
    assert.equal(uniqueSecond, 'campaign/poster-2.png');

    const described = catalog.describeAssetFile('campaign/poster.png');
    assert.equal(described.type, 'image');
    assert.equal(described.size, 9);
    assert.ok(described.md5.length === 32);
    assert.ok(described.sha256.length === 64);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
