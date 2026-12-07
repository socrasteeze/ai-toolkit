"""CPU checks for the fixed-timestep validation loss. No CUDA."""

import os
import unittest

# Empty hides the GPU but breaks this box's diffusers import (torchao probes device 0).
# -1 leaves CUDA unavailable, which is what the tests need.
os.environ["CUDA_VISIBLE_DEVICES"] = "-1"

import torch

from toolkit.fixed_val_loss import (
    FixedValLossConfig,
    aggregate_metrics,
    choose_records,
    even_indices,
    fixed_noise,
    flow_add_noise,
    pair_loss,
    rng_guard,
    schedule_timesteps,
)


class FixedValLossTests(unittest.TestCase):
    def test_config_defaults_and_absent_key(self):
        from toolkit.config_modules import TrainConfig

        bare = TrainConfig()
        self.assertIsNone(bare.fixed_val_loss)
        cfg = FixedValLossConfig({"enabled": True, "num_images": 3})
        self.assertTrue(cfg.enabled)
        self.assertIsNone(cfg.every)
        self.assertEqual(cfg.num_images, 3)
        self.assertEqual(cfg.num_timesteps, 5)
        self.assertEqual(cfg.seed, 42)
        self.assertIsNone(cfg.timesteps)
        parsed = TrainConfig(validation_loss={"enabled": False, "every": 100, "timesteps": [1000, 1]})
        self.assertFalse(parsed.fixed_val_loss.enabled)
        self.assertEqual(parsed.fixed_val_loss.every, 100)
        self.assertEqual(parsed.fixed_val_loss.timesteps, [1000.0, 1.0])

    def test_choose_records_is_sorted_and_skips_flips(self):
        records = [
            ("b", False, False),
            ("a", True, False),
            ("c", False, True),
            ("b", False, False),
            ("a", False, False),
        ]
        self.assertEqual(choose_records(records, 8), ["a", "b"])
        self.assertEqual(choose_records(records, 1), ["a"])

    def test_noise_is_stable_and_does_not_touch_the_training_rng(self):
        torch.manual_seed(123)
        state = torch.get_rng_state()
        first_draw = torch.randn(4)
        torch.set_rng_state(state)
        noise_a = fixed_noise((1, 4, 2, 2), 7)
        noise_b = fixed_noise((1, 4, 2, 2), 7)
        second_draw = torch.randn(4)
        self.assertTrue(torch.equal(noise_a, noise_b))
        self.assertFalse(torch.equal(noise_a, fixed_noise((1, 4, 2, 2), 8)))
        self.assertTrue(torch.equal(first_draw, second_draw))

    def test_rng_guard_restores_torch_state(self):
        torch.manual_seed(5)
        before = torch.get_rng_state().clone()
        with rng_guard():
            torch.randn(8)
        self.assertTrue(torch.equal(before, torch.get_rng_state()))

    def test_flow_noise_and_loss_match_the_training_formula(self):
        latent = torch.zeros(1, 4, 2, 2)
        noise = torch.ones(1, 4, 2, 2)
        t = torch.tensor([500.0])
        noisy = flow_add_noise(latent, noise, t)
        self.assertTrue(torch.allclose(noisy, torch.full_like(latent, 0.5)))
        target = noise - latent
        pred = torch.zeros_like(target)
        self.assertAlmostEqual(float(pair_loss(pred, target, "mse")), 1.0, places=5)
        self.assertAlmostEqual(float(pair_loss(target, target, "mse")), 0.0, places=6)

        class Tiny(torch.nn.Module):
            def __init__(self):
                super().__init__()
                self.scale = torch.nn.Parameter(torch.tensor(0.0))

            def forward(self, noisy_latent):
                return noisy_latent * 0 + self.scale

        model = Tiny()
        model.train()
        was_training = model.training
        with rng_guard():
            model.eval()
            with torch.no_grad():
                pred = model(noisy)
                loss = pair_loss(pred, target, "mse")
            model.train(was_training)
        self.assertTrue(model.training)
        self.assertFalse(pred.requires_grad)
        self.assertAlmostEqual(float(loss), 1.0, places=5)

    def test_aggregate_is_the_mean_and_keeps_per_timestep(self):
        metrics = aggregate_metrics([[1.0, 3.0], [1.0, 5.0]])
        self.assertAlmostEqual(metrics["loss/val"], 2.5)
        self.assertAlmostEqual(metrics["loss/val_t0"], 1.0)
        self.assertAlmostEqual(metrics["loss/val_t1"], 4.0)

    def test_even_grid_covers_the_linear_support(self):
        picked = schedule_timesteps(None, "sigmoid", 5, torch.zeros(1, 4, 8, 8), 1, 1000, None)
        full = torch.linspace(1000, 1, 1000)
        expect = full[even_indices(1000, 5)]
        self.assertTrue(torch.allclose(picked, expect))
        self.assertAlmostEqual(float(picked[0]), 1000.0)
        self.assertAlmostEqual(float(picked[-1]), 1.0)
        explicit = schedule_timesteps(None, "shift", 5, torch.zeros(1, 4, 8, 8), 2, 1000, [800, 200])
        self.assertTrue(torch.equal(explicit, torch.tensor([800.0, 200.0])))

    def test_shift_grid_matches_the_scheduler(self):
        from toolkit.samplers.custom_flowmatch_sampler import CustomFlowMatchEulerDiscreteScheduler

        latent = torch.zeros(1, 16, 64, 64)
        anima = dict(
            base_image_seq_len=256,
            base_shift=0.5,
            max_image_seq_len=4096,
            max_shift=1.15,
            num_train_timesteps=1000,
            shift=3.0,
            shift_terminal=None,
            time_shift_type="exponential",
            use_dynamic_shifting=False,
        )
        krea = dict(anima)
        krea["shift"] = 1.0
        krea["use_dynamic_shifting"] = True
        for name, raw, patch in (("anima", anima, 2), ("krea", krea, 2)):
            scheduler = CustomFlowMatchEulerDiscreteScheduler(**raw)
            picked = schedule_timesteps(scheduler, "shift", 5, latent, patch, 1000, None)
            scheduler.set_train_timesteps(1000, device="cpu", timestep_type="shift", latents=latent, patch_size=patch)
            expect = scheduler.timesteps.detach().float().cpu()[even_indices(1000, 5)]
            self.assertTrue(torch.allclose(picked, expect, atol=1e-4), name)
            linear = torch.linspace(1000, 1, 5)
            self.assertFalse(torch.allclose(picked, linear, atol=1e-2), name)


if __name__ == "__main__":
    unittest.main()
