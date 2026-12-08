import assert from 'node:assert/strict';
import test from 'node:test';

import { datasetOptionForFolder } from '../src/utils/datasetOptionMatch.ts';

// Option values are what the New Job page builds in the browser: posix path.join
// of a Windows datasets root and a dataset name ("D:\datasets/characters").
const options = [
  { value: 'D:\\datasets/char', label: 'char' },
  { value: 'D:\\datasets/characters', label: 'characters' },
];

test('backslash job path matches the posix-joined option, including a nested folder', () => {
  const match = datasetOptionForFolder('D:\\datasets\\characters\\group\\outfit', options);
  assert.equal(match.option, options[1]);
  assert.equal(match.option.value, 'D:\\datasets/characters');
  assert.equal(match.subPath, 'group/outfit');
});

test('forward-slash path matches the same option', () => {
  const match = datasetOptionForFolder('D:/datasets/characters/group/outfit', options);
  assert.equal(match.option.label, 'characters');
  assert.equal(match.subPath, 'group/outfit');
});

test('exact top-level match has an empty subpath', () => {
  const match = datasetOptionForFolder('D:\\datasets\\characters', options);
  assert.equal(match.option.label, 'characters');
  assert.equal(match.subPath, '');
});

test('a sibling with a shared name prefix does not match', () => {
  assert.equal(
    datasetOptionForFolder('D:\\datasets\\characters\\group', [{ value: 'D:\\datasets/char', label: 'char' }]),
    null,
  );
  const match = datasetOptionForFolder('D:\\datasets\\char', options);
  assert.equal(match.option.label, 'char');
  assert.equal(match.subPath, '');
});

test('Windows drive-letter case matches, other path case does not', () => {
  const match = datasetOptionForFolder('d:\\datasets\\characters\\group', options);
  assert.equal(match.option.label, 'characters');
  assert.equal(match.subPath, 'group');
  assert.equal(datasetOptionForFolder('D:\\datasets\\Characters', options), null);
});

test('a non-string folder_path does not throw', () => {
  for (const value of [undefined, null, 1, ['D:\\datasets\\characters']]) {
    assert.equal(datasetOptionForFolder(value, options), null);
  }
  assert.equal(datasetOptionForFolder('D:\\datasets\\characters', null), null);
});
