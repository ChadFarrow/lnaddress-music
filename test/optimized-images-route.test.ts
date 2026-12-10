import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server.js';
import { GET } from '../app/api/optimized-images/[filename]/route.ts';
import { resolveImageFile } from '../lib/image-file-name.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const IMAGE_DIR = path.join(ROOT, 'data', 'optimized-images');

function get(filename: string) {
  const request = new NextRequest('http://localhost/api/optimized-images/x');
  return GET(request, { params: Promise.resolve({ filename }) });
}

// Names that are not a plain image file name in the folder.
const REFUSED = [
  '../package.json',
  '../../package.json',
  '..%2Fpackage.json',
  '..%2F..%2Fpackage.json',
  '..\\package.json',
  '..',
  '.',
  '',
  '.png',
  '.hidden.png',
  'sub/disco-swag.png',
  './disco-swag.png',
  'disco-swag.png/',
  'disco-swag.png\0',
  'disco-swag.png\0.txt',
  ' disco-swag.png',
  'disco-swag.png ',
  'disco swag.png',
  'disco-swag',
  'feeds.json',
  'disco-swag.png.json',
  'disco-swag.svg',
  path.join(IMAGE_DIR, 'disco-swag.png'),
  'x'.repeat(300) + '.png',
];

test('every image in the folder still loads with its type and cache headers', async () => {
  const names = fs.readdirSync(IMAGE_DIR).filter((n) => !n.startsWith('.'));
  assert.ok(names.length > 0, 'the folder has images');
  const types: Record<string, string> = { '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
  for (const name of names) {
    const res = await get(name);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get('Content-Type'), types[path.extname(name).toLowerCase()], name);
    assert.equal(res.headers.get('Cache-Control'), 'public, max-age=31536000, immutable', name);
    assert.equal(res.headers.get('ETag'), `"${fs.statSync(path.join(IMAGE_DIR, name)).mtime.getTime()}"`, name);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*', name);
    const body = Buffer.from(await res.arrayBuffer());
    assert.ok(body.equals(fs.readFileSync(path.join(IMAGE_DIR, name))), `${name}: the body is the file`);
  }
});

test('a name that is not a plain image file name in the folder answers 404', async () => {
  for (const name of REFUSED) {
    const res = await get(name);
    assert.equal(res.status, 404, JSON.stringify(name));
    assert.match(res.headers.get('Content-Type') ?? '', /application\/json/, JSON.stringify(name));
    assert.deepEqual(await res.json(), { success: false, error: 'Optimized image not found' }, JSON.stringify(name));
  }
});

test('an unknown image name answers 404', async () => {
  const res = await get('not-here.png');
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { success: false, error: 'Optimized image not found' });
});

test('resolveImageFile accepts only a regular file inside the folder', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'image-file-name-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'images');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'a.png'), 'a');
  fs.writeFileSync(path.join(dir, 'B-c_1.JPG'), 'b');
  fs.writeFileSync(path.join(tmp, 'outside.png'), 'o');
  fs.symlinkSync(path.join(tmp, 'outside.png'), path.join(dir, 'link-out.png'));
  fs.symlinkSync(path.join(dir, 'a.png'), path.join(dir, 'link-in.png'));
  fs.mkdirSync(path.join(dir, 'folder.png'));

  assert.equal(resolveImageFile(dir, 'a.png'), fs.realpathSync(path.join(dir, 'a.png')));
  assert.equal(resolveImageFile(dir, 'B-c_1.JPG'), fs.realpathSync(path.join(dir, 'B-c_1.JPG')));
  assert.equal(resolveImageFile(dir, 'link-in.png'), fs.realpathSync(path.join(dir, 'a.png')));
  assert.equal(resolveImageFile(dir, 'link-out.png'), null, 'a link that leaves the folder');
  assert.equal(resolveImageFile(dir, 'folder.png'), null, 'a folder');
  assert.equal(resolveImageFile(dir, 'missing.png'), null);
  assert.equal(resolveImageFile(dir, '../outside.png'), null);
  assert.equal(resolveImageFile(path.join(tmp, 'no-such-dir'), 'a.png'), null);
  for (const name of REFUSED) assert.equal(resolveImageFile(dir, name), null, JSON.stringify(name));
  // Not a string at all.
  assert.equal(resolveImageFile(dir, undefined as unknown as string), null);
  assert.equal(resolveImageFile(dir, ['a.png'] as unknown as string), null);
});
