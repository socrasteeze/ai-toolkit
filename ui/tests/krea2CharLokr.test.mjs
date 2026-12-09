import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Pins the desktop Krea 2 character LoKr preset and the optimizer bump on its
// Automagic LoRA twin. No dataset or character names.
const lokrPath = path.resolve(import.meta.dirname, '..', '..', 'presets', 'krea2_char_lokr.json');
const autoPath = path.resolve(import.meta.dirname, '..', '..', 'presets', 'krea2_automagic_char_lora.json');
const lokr = JSON.parse(readFileSync(lokrPath, 'utf8'));
const p = lokr.config.process[0];

test('krea2_char_lokr uses the desktop LoKr recipe', () => {
  assert.equal(p.network.type, 'lokr');
  assert.equal(p.network.lokr_factor, 8);
  assert.equal(p.network.lokr_full_rank, true);
  assert.equal(p.network.linear, 32);
  assert.equal(p.network.linear_alpha, 32);
  assert.equal('conv' in p.network, false);
  assert.equal('conv_alpha' in p.network, false);
  assert.equal(p.train.timestep_type, 'sigmoid');
  assert.equal(p.train.batch_size, 1);
  assert.equal(p.save.save_every, 250);
  assert.equal(p.save.max_step_saves_to_keep, 12);
  assert.equal(p.train.optimizer, 'automagic4');
  assert.equal(p.train.lr, 1e-6);
  assert.deepEqual(p.train.optimizer_params, { min_lr: 1e-8, max_lr: 1e-3 });
  assert.equal(p.train.do_differential_guidance, true);
  assert.equal(p.train.differential_guidance_scale, 3);
  assert.deepEqual(p.datasets[0].resolution, [1024]);
  assert.equal(p.model.low_vram, false);
  assert.equal(p.model.qtype, 'qfloat8');
  assert.equal(p.model.qtype_te, 'qfloat8');
  assert.deepEqual(lokr.meta.step_table, {
    arch: 'krea2',
    points: [[20, 1500], [30, 1800], [50, 2500], [75, 3000]],
    max_steps: 3000,
  });
});

test('krea2_char_lokr description matches the new recipe', () => {
  const d = lokr.meta.description;
  assert.match(d, /full-rank/);
  assert.match(d, /lokr_factor 8/);
  assert.match(d, /Automagic v4/);
  assert.match(d, /automagic4/);
  assert.match(d, /sigmoid timesteps/);
  assert.match(d, /differential guidance scale 3/);
  assert.match(d, /1024 only/);
  assert.match(d, /qfloat8/);
  assert.match(d, /low_vram off/);
  assert.match(d, /CONTESTED/);
  assert.match(d, /~1e-4/);
  assert.match(d, /Automagic4's default/);
  assert.doesNotMatch(d, /adamw8bit/);
  assert.doesNotMatch(d, /linear timesteps/);
  assert.doesNotMatch(d, /krea2_24gb_gen_lora unchanged/);
  assert.doesNotMatch(d, /low_vram on/);
});

test('krea2_automagic_char_lora optimizer is automagic4', () => {
  const preset = JSON.parse(readFileSync(autoPath, 'utf8'));
  const train = preset.config.process[0].train;
  assert.equal(train.optimizer, 'automagic4');
  assert.equal(train.lr, 1e-6);
  assert.equal(train.timestep_type, 'linear');
  assert.deepEqual(train.optimizer_params, {
    weight_decay: 0,
    min_lr: 1e-8,
    max_lr: 1e-3,
  });
  assert.match(preset.meta.description, /automagic4/);
  assert.doesNotMatch(preset.meta.description, /automagic3/);
});
