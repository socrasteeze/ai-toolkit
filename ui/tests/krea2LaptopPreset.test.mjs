import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { BUILTIN_PRESET_NAMES } from '../src/server/builtinPresets.ts';

// Pins the 16 GB RTX 5080 laptop Krea 2 character LoRA to the 2026-12-04 measurement.
// No dataset or character names.
const file = path.resolve(import.meta.dirname, '..', '..', 'presets', 'krea2_laptop_char_lora.json');
const preset = JSON.parse(readFileSync(file, 'utf8'));
const p = preset.config.process[0];

test('krea2_laptop_char_lora matches the measured 16 GB laptop recipe', () => {
  assert.equal(p.model.arch, 'krea2');
  assert.equal(p.model.name_or_path, 'S:\\ai-toolkit\\models\\krea\\raw.safetensors');
  assert.equal(p.model.quantize, true);
  assert.equal(p.model.qtype, 'qfloat8');
  assert.equal(p.model.quantize_te, true);
  assert.equal(p.model.qtype_te, 'qfloat8');
  assert.equal(p.model.low_vram, true);
  assert.equal(p.model.layer_offloading, true);
  assert.equal(p.model.layer_offloading_transformer_percent, 0.45);
  assert.equal(p.model.layer_offloading_text_encoder_percent, 1);
  assert.equal(p.model.compile, false);
  assert.equal(p.model.block_compile, false);
  assert.deepEqual(p.datasets[0].resolution, [768]);
  assert.equal(p.datasets[0].cache_latents, true);
  assert.equal(p.datasets[0].cache_latents_to_disk, true);
  assert.equal(p.train.batch_size, 1);
  assert.equal(p.train.gradient_accumulation, 1);
  assert.equal(p.train.gradient_checkpointing, true);
  assert.equal(p.train.cache_text_embeddings, true);
  assert.equal(p.train.unload_text_encoder, true);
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
  assert.deepEqual(p.train.ema_config, { use_ema: true, ema_decay: 0.99 });
  assert.equal(p.save.save_every, 250);
  assert.equal(p.save.max_step_saves_to_keep, 20);
  assert.deepEqual(preset.meta.step_table, {
    arch: 'krea2',
    points: [[20, 1500], [30, 1800], [50, 2500], [75, 3000]],
    max_steps: 3000,
  });
});

test('krea2_laptop_char_lora samples use the trigger placeholder', () => {
  assert.equal(p.sample.width, 768);
  assert.equal(p.sample.height, 768);
  assert.ok(p.sample.samples.length > 0);
  for (const s of p.sample.samples) assert.match(s.prompt, /\[trigger\]/);
  assert.equal(p.trigger_word, null);
});

test('krea2_laptop_char_lora description records the measurement and why compile stays off', () => {
  const d = preset.meta.description;
  assert.match(d, /16 GB RTX 5080 laptop/);
  assert.match(d, /4\.86/);
  assert.match(d, /compile crashes with layer offloading/);
  assert.match(d, /Expected FakeTensor after unwrapping, got Float8AQTTensorImpl/);
  assert.match(d, /block_compile must stay OFF/);
  assert.match(d, /step table/i);
  assert.match(d, /actual loss low point/);
  assert.match(d, /let previews decide/);
  assert.doesNotMatch(d, /just before the loss bottom/);
});

test('krea2_laptop_char_lora is a registered built-in', () => {
  assert.equal(BUILTIN_PRESET_NAMES.has('krea2_laptop_char_lora'), true);
});
