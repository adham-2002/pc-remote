import test from 'node:test';
import assert from 'node:assert/strict';
import { createDownloads } from '../src/core/downloads.js';

test('download resolves before 10 minutes, null after, null after clear, tokens differ', () => {
  let time = 1_000_000;
  const downloads = createDownloads({ now: () => time });
  const first = downloads.create('C:\\files\\تقرير final.pdf');
  const second = downloads.create('C:\\files\\تقرير final.pdf');
  const token = first.urlPath.split('/')[2];
  assert.match(first.urlPath, /^\/d\/[A-Za-z0-9_-]{43}\/[^/ ]+$/);
  assert.equal(decodeURIComponent(first.urlPath.split('/')[3]), 'تقرير final.pdf');
  assert.notEqual(first.urlPath, second.urlPath);
  assert.equal(Date.parse(first.expiresAt), time + 600_000);
  time += 599_999;
  assert.equal(downloads.resolve(token), 'C:\\files\\تقرير final.pdf');
  time += 2;
  assert.equal(downloads.resolve(token), null);
  const third = downloads.create('C:\\a.txt').urlPath.split('/')[2];
  downloads.clear();
  assert.equal(downloads.resolve(third), null);
  assert.equal(downloads.resolve('guess'), null);
  assert.equal(downloads.resolve(undefined), null);
});
