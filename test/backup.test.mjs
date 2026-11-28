import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackup, inspectBackup, mergeBackup } from '../src/backup.mjs';

const source = {
  books: [
    { id: 'pdf-1', tracked: true, url: 'https://example.org/handbook.pdf#page=9',
      title: 'Handbook', type: 'online', shelfId: 'notes', firstOpenedAt: 1,
      lastOpenedAt: 1700, readSeconds: 652, openCount: 5,
      progress: {version: 1, page: 29, offset: .42, zoom: 1.25, pageCount: 112, updatedAt: 1750} },
    { id: 'pdf-2', tracked: true, url: 'file:///Users/me/Library/reference.pdf',
      title: 'Reference', type: 'local', shelfId: 'reading',
      firstOpenedAt: 10, lastOpenedAt: 400, readSeconds: 22, openCount: 2 },
    { id: 'old-automatic', tracked: false, url: 'https://example.org/old.pdf' }
  ],
  shelves: [
    { id: 'reading', name: '未分类' },
    { id: 'notes', name: '资料' }
  ]
};

test('backup includes explicitly added PDF records, categories and future progress fields', () => {
  const backup = createBackup(source, '2026-11-25T09:00:00.000Z');
  assert.equal(backup.format, 'weblibrary-records');
  assert.equal(backup.schemaVersion, 4);
  assert.equal(backup.records.length, 2);
  assert.equal(backup.categories.length, 2);
  assert.equal(backup.records[0].progress.page, 29);
  assert.equal(backup.records[0].readSeconds, 652);
  assert.deepEqual(inspectBackup(backup), { records: 2, categories: 2 });
  assert.ok(!JSON.stringify(backup).includes('old-automatic'));
});

test('round trip into a new extension retains categories, URL, local paths and reading stats', () => {
  const backup = JSON.parse(JSON.stringify(createBackup(source)));
  const result = mergeBackup({ books: [], shelves: [{ id: 'reading', name: '未分类' }] }, backup);
  assert.equal(result.addedRecords, 2);
  assert.equal(result.addedCategories, 1);
  assert.equal(result.books.length, 2);
  assert.equal(result.books[0].progress.page, 29);
  assert.equal(result.books[0].readSeconds, 652);
  assert.equal(result.books[0].shelfId, result.shelves.find(s => s.name === '资料').id);
  assert.equal(result.books[1].url, source.books[1].url);
  assert.equal(result.books[1].type, 'local');
  assert.equal(result.books[1].tracked, true);
});

test('import is idempotent and never removes newer existing records', () => {
  const backup = createBackup(source);
  const original = {
    books: [{
      id: 'current-123', tracked: true, url: 'https://example.org/handbook.pdf',
      title: 'Custom Title', shelfId: 'reading', type: 'online',
      firstOpenedAt: 1, lastOpenedAt: 2400, readSeconds: 900, openCount: 11,
      progress: {version: 1, page: 45, offset: .1, zoom: 1.3, pageCount: 112, updatedAt: 2400}
    }],
    shelves: [{ id: 'reading', name: '未分类' }]
  };
  const merged = mergeBackup(original, backup);
  assert.equal(merged.addedRecords, 1);
  assert.equal(merged.existingRecords, 1);
  assert.equal(merged.books.length, 2);
  const kept = merged.books.find(b => b.url === 'https://example.org/handbook.pdf');
  assert.equal(kept.id, 'current-123');
  assert.equal(kept.title, 'Custom Title');
  assert.equal(kept.shelfId, 'reading');
  assert.equal(kept.readSeconds, 900);
  assert.equal(kept.progress.page, 45);
  const second = mergeBackup({ books: merged.books, shelves: merged.shelves }, backup);
  assert.equal(second.addedRecords, 0);
  assert.equal(second.existingRecords, 2);
  assert.equal(second.books.length, 2);
  assert.equal(second.shelves.length, merged.shelves.length);
});

test('category ID collision preserves both distinct categories and remaps imported books', () => {
  const existing = { books: [], shelves: [{ id: 'notes', name: 'Existing' }] };
  const result = mergeBackup(existing, createBackup(source));
  assert.equal(result.shelves.length, 3);
  const imported = result.shelves.find(c => c.name === '资料');
  assert.notEqual(imported.id, 'notes');
  assert.equal(result.books.find(b => b.title === 'Handbook').shelfId, imported.id);
});

test('invalid backup cannot be applied or overwrite current records', () => {
  const valid = createBackup(source);
  const bad = [
    { ...valid, schemaVersion: 99 },
    { ...valid, format: 'random-file' },
    { ...valid, records: [{ ...valid.records[0], url: 'chrome://settings' }] },
    { ...valid, records: [{ ...valid.records[0], tracked: false }] },
    { ...valid, records: [{ ...valid.records[0], readSeconds: -20 }] },
    { ...valid, categories: [{ id: 'x', name: '' }] },
    { ...valid, categories: [valid.categories[0], valid.categories[0]] },
    { ...valid, records: [valid.records[0], valid.records[0]] },
    { ...valid, records: [{ ...valid.records[0], progress: { page: 4, offset: 0.3, zoom: 1, pageCount: 3, updatedAt: 1 } }] }
  ];
  for (const input of bad) assert.throws(() => mergeBackup(source, input));
  assert.equal(source.books.length, 3, 'invalid import never mutates existing records');
});

test('v1–v3 backups stay compatible and v4 round trips web bookmarks with hash intact', () => {
  const old = createBackup(source);
  const legacy = { ...old, schemaVersion: 1, records: old.records.map(({kind, ...r}) => r) };
  const migrated = mergeBackup({books: [], shelves: []}, legacy);
  assert.equal(migrated.books[0].kind, 'pdf');
  const web = {...source.books[1], id: 'web-1', type: 'online', kind: 'web',
    url: 'https://example.org/#/docs', title: 'Web docs'};
  const backup = createBackup({ ...source, books: [...source.books, web] });
  assert.equal(backup.schemaVersion, 4);
  const result = mergeBackup({books: [], shelves: []}, {...backup,schemaVersion:2});
  assert.equal(result.books.find(b => b.id === 'web-1').url, web.url);
  assert.equal(result.books.find(b => b.id === 'web-1').kind, 'web');
  assert.equal(mergeBackup({books:[],shelves:[]},{...backup,schemaVersion:3}).books[0].progress.page,29);
  assert.equal(mergeBackup(result, backup).addedRecords, 0);
  assert.throws(() => inspectBackup({...backup, schemaVersion: 1}));
});
