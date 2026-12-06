// Contract test for the jobs-list architecture filter. Fixtures use invented jobs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/archFilter.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const archFilter = {};
new Function('exports', 'require', outputText)(archFilter, () => {
  throw new Error('archFilter.ts has no imports');
});

const {
  UNKNOWN_ARCH,
  extractJobArch,
  archLabel,
  archFilterOptions,
  parseStoredArchFilter,
  filterJobsByArch,
} = archFilter;

function job(name, arch) {
  if (arch === undefined) return { name, job_config: '{not json' };
  if (arch === null) return { name, job_config: JSON.stringify({ config: { process: [{ model: {} }] } }) };
  return { name, job_config: JSON.stringify({ config: { process: [{ model: { arch } }] } }) };
}

test('arch comes from config.process[0].model.arch', () => {
  assert.equal(extractJobArch(job('job_a', 'anima')), 'anima');
  assert.equal(extractJobArch(job('job_b', ' flux2_klein_9b ')), 'flux2_klein_9b');
  assert.equal(extractJobArch({ name: 'job_c', job_config: { config: { process: [{ model: { arch: 'krea2' } }] } } }), 'krea2');
});

test('missing or unreadable config is the Unknown bucket', () => {
  assert.equal(UNKNOWN_ARCH, '');
  assert.equal(extractJobArch(job('job_a', null)), UNKNOWN_ARCH);
  assert.equal(extractJobArch(job('job_b', '   ')), UNKNOWN_ARCH);
  assert.equal(extractJobArch(job('job_c')), UNKNOWN_ARCH);
  assert.equal(extractJobArch({ name: 'job_d', job_config: '' }), UNKNOWN_ARCH);
  assert.equal(extractJobArch({ name: 'job_e', job_config: null }), UNKNOWN_ARCH);
  assert.equal(extractJobArch({ name: 'job_f' }), UNKNOWN_ARCH);
  assert.equal(extractJobArch({ name: 'job_g', job_config: JSON.stringify({ config: { process: [] } }) }), UNKNOWN_ARCH);
  assert.equal(extractJobArch({ name: 'job_h', job_config: JSON.stringify({ config: { process: [{ model: { arch: 1 } }] } }) }), UNKNOWN_ARCH);
});

test('known arch ids use short labels and other ids are prettified', () => {
  assert.equal(archLabel('anima'), 'Anima');
  assert.equal(archLabel('krea2'), 'Krea 2');
  assert.equal(archLabel('flux'), 'FLUX.1');
  assert.equal(archLabel('flux2_klein_9b'), 'Klein 9B');
  assert.equal(archLabel('k9b'), 'Klein 9B');
  assert.equal(archLabel('k4b'), 'Klein 4B');
  assert.equal(archLabel(UNKNOWN_ARCH), 'Unknown');
  assert.equal(archLabel('some_new_arch'), 'Some New Arch');
  assert.equal(archLabel('wan21:14b'), 'Wan21 14B');
});

test('options are the archs actually present, with counts, Unknown last', () => {
  const jobs = [
    job('job_a', 'flux'),
    job('job_b', 'anima'),
    job('job_c', 'anima'),
    job('job_d', null),
    job('job_e'),
  ];
  assert.deepEqual(archFilterOptions(jobs), [
    { id: 'anima', label: 'Anima', count: 2 },
    { id: 'flux', label: 'FLUX.1', count: 1 },
    { id: UNKNOWN_ARCH, label: 'Unknown', count: 2 },
  ]);
  assert.deepEqual(archFilterOptions([]), []);
});

test('All, one arch, and several archs filter without dropping the others', () => {
  const jobs = [job('job_a', 'anima'), job('job_b', 'flux'), job('job_c', 'krea2'), job('job_d', null)];
  const names = selected => filterJobsByArch(jobs, selected).map(item => item.name);
  assert.deepEqual(names([]), ['job_a', 'job_b', 'job_c', 'job_d']);
  assert.deepEqual(names(null), ['job_a', 'job_b', 'job_c', 'job_d']);
  assert.deepEqual(names(['flux']), ['job_b']);
  assert.deepEqual(names(['anima', 'krea2']), ['job_a', 'job_c']);
  assert.deepEqual(names([UNKNOWN_ARCH]), ['job_d']);
});

test('a saved arch that is no longer in the list is ignored', () => {
  const jobs = [job('job_a', 'anima'), job('job_b', 'flux')];
  assert.deepEqual(filterJobsByArch(jobs, ['retired_arch']).map(item => item.name), ['job_a', 'job_b']);
  assert.deepEqual(filterJobsByArch(jobs, ['anima', 'retired_arch']).map(item => item.name), ['job_a']);
  assert.deepEqual(parseStoredArchFilter(null), []);
  assert.deepEqual(parseStoredArchFilter('not-json'), []);
  assert.deepEqual(parseStoredArchFilter('{"anima":true}'), []);
  assert.deepEqual(parseStoredArchFilter('["anima","retired_arch"]'), ['anima', 'retired_arch']);
  assert.deepEqual(
    filterJobsByArch(jobs, parseStoredArchFilter('["retired_arch"]')).map(item => item.name),
    ['job_a', 'job_b'],
  );
});
