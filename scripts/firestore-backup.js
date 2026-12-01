#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const { isDeepStrictEqual, parseArgs } = require('node:util');

const FORMAT = 'idea-club-firestore-v1';
const projectPattern = /^[a-z0-9][a-z0-9-]*$/;
const databaseRoot = project => `projects/${project}/databases/(default)/documents`;
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');

function firestoreRequest(origin, credential) {
  return async function request(path, { body, query } = {}) {
    const url = new URL('/v1/' + path, origin);
    for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, value);
    const token = credential ? (await credential.getAccessToken()).access_token : 'owner';
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(60_000)
    });
    if (!response.ok) throw new Error(`Firestore HTTP ${response.status} at ${path}`);
    return response.json();
  };
}

async function* pages(requestPage, key) {
  let pageToken;
  const seen = new Set();
  do {
    const result = await requestPage(pageToken ? { pageToken } : {});
    const entries = result[key] ?? [];
    assert.ok(Array.isArray(entries), 'Invalid Firestore page: ' + key);
    yield* entries;
    pageToken = result.nextPageToken;
    if (pageToken) {
      assert.ok(!seen.has(pageToken), 'Repeated Firestore page token');
      seen.add(pageToken);
    }
  } while (pageToken);
}

function collectionIds(request, parent, readTime) {
  return pages(page => request(encodePath(parent) + ':listCollectionIds', {
    body: { pageSize: 100, ...(readTime ? { readTime } : {}), ...page }
  }), 'collectionIds');
}

function documentCounts(documents) {
  const counts = new Map();
  for (const { name } of documents) {
    const collection = name.slice(0, name.lastIndexOf('/')).split('/').at(-1);
    counts.set(collection, (counts.get(collection) || 0) + 1);
  }
  return Object.fromEntries(counts);
}

async function readBackup(request, project, readTime = new Date(Date.now() - 5000).toISOString()) {
  const documents = [];
  async function visit(parent) {
    for await (const id of collectionIds(request, parent, readTime)) {
      for await (const doc of pages(page => request(encodePath(parent + '/' + id), {
        query: { pageSize: 100, showMissing: true, ...(readTime ? { readTime } : {}), ...page }
      }), 'documents')) {
        assert.ok(doc.name.startsWith(parent + '/' + id + '/'), 'Unexpected Firestore document path');
        // A missing parent can still have subcollections. Real empty documents have createTime.
        if (doc.createTime) documents.push(doc);
        await visit(doc.name);
      }
    }
  }
  await visit(databaseRoot(project));
  return { format: FORMAT, project, readTime, counts: documentCounts(documents), documents };
}

function validateBackup(backup) {
  assert.equal(backup.format, FORMAT);
  assert.ok(typeof backup.project === 'string' && projectPattern.test(backup.project), 'Invalid source project');
  assert.ok(backup.readTime === null || Number.isFinite(Date.parse(backup.readTime)), 'Invalid backup time');
  assert.ok(Array.isArray(backup.documents), 'Missing backup documents');
  const root = databaseRoot(backup.project) + '/';
  const paths = new Set();
  for (const doc of backup.documents) {
    assert.ok(typeof doc.name === 'string' && doc.name.startsWith(root), 'Document outside backup database');
    const segments = doc.name.slice(root.length).split('/');
    assert.ok(segments.length % 2 === 0 && segments.every(segment => segment && segment !== '.' && segment !== '..'), 'Invalid document path');
    assert.ok(!paths.has(doc.name), 'Duplicate document path');
    assert.ok(doc.fields === undefined || (doc.fields && typeof doc.fields === 'object' && !Array.isArray(doc.fields)), 'Invalid document fields');
    paths.add(doc.name);
  }
  assert.deepEqual(documentCounts(backup.documents), backup.counts, 'Backup document counts do not match');
}

function rebaseFields(fields, source, target) {
  function rebaseValue(value) {
    if (value.referenceValue?.startsWith(source + '/')) {
      return { referenceValue: target + value.referenceValue.slice(source.length) };
    }
    if (value.mapValue?.fields) {
      return { mapValue: { fields: rebaseFields(value.mapValue.fields, source, target) } };
    }
    if (value.arrayValue?.values) {
      return { arrayValue: { values: value.arrayValue.values.map(rebaseValue) } };
    }
    return value;
  }
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, rebaseValue(value)]));
}

async function restoreAndVerify(request, backup, project) {
  validateBackup(backup);
  const target = databaseRoot(project);
  const source = databaseRoot(backup.project);
  for await (const id of collectionIds(request, target)) {
    throw new Error('Restore requires an empty emulator database. Found collection: ' + id);
  }
  const expected = new Map();
  for (const doc of backup.documents) {
    const name = target + doc.name.slice(source.length);
    const fields = rebaseFields(doc.fields || {}, source, target);
    await request(encodePath(target) + ':commit', {
      body: { writes: [{ update: { name, fields }, currentDocument: { exists: false } }] }
    });
    expected.set(name, fields);
  }
  const restored = await readBackup(request, project, null);
  const actual = new Map(restored.documents.map(doc => [doc.name, doc.fields || {}]));
  assert.deepEqual(restored.counts, backup.counts, 'Restored collection counts differ');
  // Compare per document without dumping sensitive field values to the terminal.
  for (const [name, fields] of expected) {
    if (!isDeepStrictEqual(actual.get(name), fields)) {
      throw new Error('Restored fields differ in collection ' + name.split('/').at(-2));
    }
  }
  return restored.counts;
}

async function saveBackup(file, backup) {
  validateBackup(backup);
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(backup) + '\n', { flag: 'wx', mode: 0o600 });
    await fs.link(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { project: { type: 'string' }, file: { type: 'string' }, emulator: { type: 'string' } }
  });
  const [mode] = positionals;
  const { project, file, emulator } = values;
  if (positionals.length !== 1 || !['export', 'restore-test'].includes(mode) || !project || !projectPattern.test(project) || !file) {
    throw new Error('Usage: node scripts/firestore-backup.js <export|restore-test> --project ID --file PATH [--emulator 127.0.0.1:PORT]');
  }
  if (emulator && (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(emulator) || !project.startsWith('demo-'))) {
    throw new Error('Emulator commands require 127.0.0.1:PORT and a demo- project');
  }
  if (mode === 'restore-test' && !emulator) throw new Error('Restore is supported only in a local emulator');
  let credential;
  if (!emulator) {
    if (process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Set --emulator explicitly when FIRESTORE_EMULATOR_HOST is configured');
    credential = require('firebase-admin/app').applicationDefault();
  }
  const request = firestoreRequest(emulator ? 'http://' + emulator : 'https://firestore.googleapis.com', credential);
  if (mode === 'export') {
    const backup = await readBackup(request, project, emulator ? null : undefined);
    await saveBackup(file, backup);
    console.log(JSON.stringify({ project, readTime: backup.readTime, documents: backup.documents.length, counts: backup.counts }, null, 2));
  } else {
    const backup = JSON.parse(await fs.readFile(file, 'utf8'));
    const counts = await restoreAndVerify(request, backup, project);
    console.log(JSON.stringify({ project, verified: backup.documents.length, counts }, null, 2));
  }
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { readBackup, restoreAndVerify, saveBackup };
