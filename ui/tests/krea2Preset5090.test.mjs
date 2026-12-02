import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Pins krea2_5090_char_lora to the desktop 5090 recipe (community step table from
// 2026-10-11; training knobs from one run on this trainer) and that table's text.
// The step advisor is per-arch, so the table lives in the preset description.
const file = path.resolve(import.meta.dirname, '..', '..', 'presets', 'krea2_5090_char_lora.json');
const preset = JSON.parse(readFileSync(file, 'utf8'));
const p = preset.config.process[0];

test('krea2_5090_char_lora matches the desktop 5090 recipe', () => {
  assert.equal(p.model.arch, 'krea2');
  assert.equal(p.model.name_or_path, 'krea/Krea-2-Raw');
  assert.equal(p.model.quantize, true);
  assert.equal(p.model.qtype, 'qfloat8');
  assert.equal(p.model.quantize_te, true);
  assert.equal(p.model.qtype_te, 'qfloat8');
  assert.equal(p.model.low_vram, false);
  assert.equal(p.model.compile, true);
  assert.equal(p.model.block_compile, true);
  assert.equal(p.network.type, 'lora');
  assert.equal(p.network.linear, 32);
  assert.equal(p.network.linear_alpha, 32);
  assert.equal(p.network.conv, 16);
  assert.equal(p.network.conv_alpha, 16);
  assert.equal(p.train.optimizer, 'adamw8bit');
  assert.equal(p.train.lr, 1e-4);
  assert.equal(p.train.optimizer_params.weight_decay, 0.0001);
  assert.equal(p.train.timestep_type, 'sigmoid');
  assert.equal(p.train.content_or_style, 'balanced');
  assert.equal(p.train.disable_sampling, true);
  assert.equal(p.train.loss_sync_every, 4);
  assert.deepEqual(p.train.ema_config, { use_ema: true, ema_decay: 0.99 });
  assert.equal(p.train.batch_size, 1);
  assert.equal(p.train.gradient_accumulation, 1);
  assert.equal(p.train.steps, 1800);
  assert.deepEqual(p.datasets[0].resolution, [1024]);
  assert.equal(p.datasets[0].caption_ext, 'txt');
  assert.equal(p.save.save_every, 250);
  assert.equal(p.save.max_step_saves_to_keep, 20);
});

test('krea2_5090_char_lora samples render at 1024 with the trigger placeholder', () => {
  assert.equal(p.sample.width, 1024);
  assert.equal(p.sample.height, 1024);
  assert.ok(p.sample.samples.length > 0);
  for (const s of p.sample.samples) assert.match(s.prompt, /\[trigger\]/);
});

test('krea2_5090_char_lora description carries the step table and community caveat', () => {
  const d = preset.meta.description;
  for (const row of ['20 images ~1500', '30 ~1800', '50 ~2500', '100 ~3500']) assert.ok(d.includes(row), row);
  assert.match(d, /community/i);
  assert.match(d, /NOT measured on this fork/);
});
