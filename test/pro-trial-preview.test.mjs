import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

test('trial welcome preview stays outside the production extension payload', async () => {
  const preview = await readFile(new URL('../previews/pro-trial/index.html', import.meta.url), 'utf8');
  for (const text of ['7 days of Pro', '100 GB', 'Unlimited synced records', '10 devices', 'Local and online PDF cloud sync', 'Start free trial', 'Continue with Free', 'No credit card required']) assert.ok(preview.includes(text), text);
  assert.match(preview, /<button[^>]*disabled[^>]*>Start free trial/);
  assert.match(preview, /<button[^>]*disabled[^>]*>Continue with Free/);
  const manifest = await readFile(new URL('../manifest.json', import.meta.url), 'utf8');
  assert.doesNotMatch(manifest, /previews\/|pro-trial/);
  const runtime = await readdir(new URL('../src/', import.meta.url));
  assert.ok(!runtime.some(name => name.includes('pro-trial')));
  const welcome = await readFile(new URL('../src/welcome.html', import.meta.url), 'utf8');
  assert.doesNotMatch(welcome, /Start free trial|pro-trial/);
});
