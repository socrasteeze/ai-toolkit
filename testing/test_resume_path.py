import json
import os
import tempfile
import unittest
from collections import OrderedDict
from types import SimpleNamespace
from unittest import mock

import torch
import yaml
from safetensors.torch import save_file

from jobs.process.BaseSDTrainProcess import BaseSDTrainProcess
from toolkit.resume_archive import archive_unnumbered_final, is_unnumbered_final, numbered_save_path


class LatestSavePathTest(unittest.TestCase):
    def _latest(self, names, dirs=()):
        """names and dirs are oldest to newest; each entry gets a later creation time."""
        with tempfile.TemporaryDirectory() as root:
            order = {}
            for n, name in enumerate([*names, *dirs]):
                path = os.path.join(root, name)
                if name in dirs:
                    os.mkdir(path)
                else:
                    open(path, 'w').close()
                order[path] = n
            process = SimpleNamespace(job=SimpleNamespace(name='run'), save_root=root, network_config=None)
            with mock.patch('os.path.getctime', side_effect=order.__getitem__):
                latest = BaseSDTrainProcess.get_latest_save_path(process, include_pretrained_lora=False)
            return latest and os.path.basename(latest)

    def test_newer_sidecar_is_ignored(self):
        self.assertEqual(
            self._latest(['run_000000100.safetensors', 'run.safetensors', 'run.swarm.json']),
            'run.safetensors',
        )

    def test_only_sidecars_means_nothing_to_resume(self):
        self.assertIsNone(self._latest(['run.swarm.json']))

    def test_pt_saves_still_resume(self):
        self.assertEqual(self._latest(['run_000000100.safetensors', 'run_000000200.pt']), 'run_000000200.pt')

    def test_diffusers_folder_saves_still_resume(self):
        self.assertEqual(self._latest(['run_000000100.safetensors'], dirs=['run_000000200']), 'run_000000200')


class ArchiveUnnumberedFinalTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self._print = mock.patch('toolkit.resume_archive.print_acc').start()

    def tearDown(self):
        mock.patch.stopall()
        self._tmp.cleanup()

    def _ckpt(self, name, step=3000, meta=None):
        path = os.path.join(self.root, name)
        if meta is None:
            meta = {'training_info': json.dumps({'step': step, 'epoch': 2})}
        save_file({'weight': torch.tensor([1.0])}, path, metadata=meta)
        return path

    def _bytes(self, path):
        with open(path, 'rb') as handle:
            return handle.read()

    def _names(self):
        return set(os.listdir(self.root))

    def test_copies_safetensors_using_metadata_step(self):
        src = self._ckpt('run.safetensors', step=3000)
        with open(os.path.join(self.root, 'run.swarm.json'), 'w') as handle:
            handle.write('swarm')
        with open(os.path.join(self.root, 'run.yaml'), 'w') as handle:
            handle.write('sidecar')
        with open(os.path.join(self.root, 'config.yaml'), 'w') as handle:
            handle.write('job')
        with open(os.path.join(self.root, 'optimizer.pt'), 'w') as handle:
            handle.write('opt')

        dest = archive_unnumbered_final(src, self.root)

        self.assertEqual(os.path.basename(dest), 'run_000003000.safetensors')
        self.assertTrue(os.path.isfile(src))
        self.assertEqual(self._bytes(dest), self._bytes(src))
        self.assertEqual(self._bytes(os.path.join(self.root, 'run_000003000.swarm.json')), b'swarm')
        self.assertEqual(self._bytes(os.path.join(self.root, 'run_000003000.yaml')), b'sidecar')
        self.assertFalse(os.path.exists(os.path.join(self.root, 'config_000003000.yaml')))
        self.assertFalse(os.path.exists(os.path.join(self.root, 'optimizer_000003000.pt')))
        self.assertEqual(self._bytes(os.path.join(self.root, 'config.yaml')), b'job')
        self.assertEqual(self._bytes(os.path.join(self.root, 'optimizer.pt')), b'opt')
        logged = ' '.join(call.args[0] for call in self._print.call_args_list)
        self.assertIn('Archived un-numbered final run.safetensors to run_000003000.safetensors (step 3000)', logged)

    def test_destination_exists_is_not_overwritten(self):
        src = self._ckpt('run.safetensors', step=3000)
        dest = os.path.join(self.root, 'run_000003000.safetensors')
        save_file({'weight': torch.tensor([2.0])}, dest, metadata={'format': 'pt'})
        kept = self._bytes(dest)
        with open(os.path.join(self.root, 'run.yaml'), 'w') as handle:
            handle.write('new')
        with open(os.path.join(self.root, 'run_000003000.yaml'), 'w') as handle:
            handle.write('old')

        self.assertIsNone(archive_unnumbered_final(src, self.root))

        self.assertEqual(self._bytes(dest), kept)
        self.assertEqual(self._bytes(os.path.join(self.root, 'run_000003000.yaml')), b'old')
        self.assertTrue(os.path.isfile(src))
        logged = ' '.join(call.args[0] for call in self._print.call_args_list)
        self.assertIn('already exists', logged)

    def test_numbered_resume_is_not_copied(self):
        src = self._ckpt('run_000003000.safetensors', step=3000)
        before = self._names()

        self.assertIsNone(archive_unnumbered_final(src, self.root))

        self.assertEqual(self._names(), before)
        self.assertFalse(os.path.exists(os.path.join(self.root, 'run_000003000_000003000.safetensors')))
        self.assertFalse(is_unnumbered_final(src, self.root))
        self._print.assert_not_called()

    def test_missing_step_is_not_copied(self):
        src = self._ckpt('run.safetensors', meta={'format': 'pt'})
        with open(os.path.join(self.root, 'run.yaml'), 'w') as handle:
            handle.write('sidecar')

        self.assertIsNone(archive_unnumbered_final(src, self.root))

        self.assertEqual(self._names(), {'run.safetensors', 'run.yaml'})
        self._print.assert_called_once()
        self.assertIn('no step in metadata', self._print.call_args.args[0])

    def test_lora_suffix_pads_without_treating_suffix_as_step(self):
        src = self._ckpt('run_LoRA.safetensors', step=250)
        dest = archive_unnumbered_final(src, self.root)

        self.assertTrue(is_unnumbered_final(src, self.root))
        self.assertEqual(
            numbered_save_path(src, 250),
            os.path.join(self.root, 'run_LoRA_000000250.safetensors'),
        )
        self.assertEqual(os.path.basename(dest), 'run_LoRA_000000250.safetensors')
        self.assertFalse(os.path.exists(os.path.join(self.root, 'run_000000250.safetensors')))
        self.assertTrue(os.path.isfile(src))

        numbered = dest
        self._print.reset_mock()
        self.assertIsNone(archive_unnumbered_final(numbered, self.root))
        self.assertFalse(os.path.exists(os.path.join(self.root, 'run_LoRA_000000250_000000250.safetensors')))
        self._print.assert_not_called()

    def test_refiner_pt_and_diffusers_folder(self):
        refiner = self._ckpt('run_refiner.safetensors', step=3000)
        self.assertEqual(
            os.path.basename(archive_unnumbered_final(refiner, self.root)),
            'run_refiner_000003000.safetensors',
        )

        pt = os.path.join(self.root, 'trigger.pt')
        torch.save({'step': 3000, 'sd_checkpoint': None, 'vec': torch.zeros(1)}, pt)
        self.assertEqual(
            os.path.basename(archive_unnumbered_final(pt, self.root)),
            'trigger_000003000.pt',
        )
        self.assertTrue(os.path.isfile(pt))

        folder = os.path.join(self.root, 'run')
        os.makedirs(folder)
        # save() dumps an OrderedDict. PyYAML tags that; a plain SafeLoader cannot read it.
        meta = OrderedDict({'training_info': OrderedDict({'step': 3000, 'epoch': 1})})
        with open(os.path.join(folder, 'aitk_meta.yaml'), 'w') as handle:
            yaml.dump(meta, handle)
        with open(os.path.join(folder, 'weights.bin'), 'wb') as handle:
            handle.write(b'weights')
        copied = archive_unnumbered_final(folder, self.root)
        self.assertEqual(os.path.basename(copied), 'run_000003000')
        self.assertEqual(self._bytes(os.path.join(copied, 'weights.bin')), b'weights')
        self.assertTrue(os.path.isdir(folder))

    def test_embedding_safetensors_step_field(self):
        # Embedding saves store step at the top level, not under training_info.
        src = self._ckpt('trigger.safetensors', meta={'step': '3000'})
        dest = archive_unnumbered_final(src, self.root)
        self.assertEqual(os.path.basename(dest), 'trigger_000003000.safetensors')

    def test_outside_save_root_and_skip_path_and_worker_are_ignored(self):
        src = self._ckpt('run.safetensors', step=3000)
        with tempfile.TemporaryDirectory() as other:
            self.assertIsNone(archive_unnumbered_final(src, other))
        self.assertIsNone(archive_unnumbered_final(src, self.root, skip_path=src))
        self.assertIsNone(archive_unnumbered_final(src, self.root, is_main_process=False))
        self.assertEqual(self._names(), {'run.safetensors'})
        self._print.assert_not_called()

    def test_metadata_hook_archives_even_when_start_step_is_set(self):
        src = self._ckpt('run.safetensors', step=3000)
        process = SimpleNamespace(
            accelerator=SimpleNamespace(is_main_process=True),
            network_config=None,
            train_config=SimpleNamespace(start_step=50),
            save_root=self.root,
            step_num=0,
            start_step=0,
            epoch_num=0,
        )
        with mock.patch('jobs.process.BaseSDTrainProcess.print_acc'):
            BaseSDTrainProcess.load_training_state_from_metadata(process, src)
        self.assertTrue(os.path.isfile(os.path.join(self.root, 'run_000003000.safetensors')))
        self.assertEqual(process.step_num, 0)

        process.train_config.start_step = None
        os.remove(os.path.join(self.root, 'run_000003000.safetensors'))
        with mock.patch('jobs.process.BaseSDTrainProcess.print_acc'):
            BaseSDTrainProcess.load_training_state_from_metadata(process, src)
        self.assertEqual(process.step_num, 3000)
        self.assertEqual(process.start_step, 3000)
        self.assertTrue(os.path.isfile(os.path.join(self.root, 'run_000003000.safetensors')))

    def test_metadata_hook_reads_diffusers_ordered_dict_meta(self):
        folder = os.path.join(self.root, 'run')
        os.makedirs(folder)
        meta = OrderedDict({'training_info': OrderedDict({'step': 3000, 'epoch': 4})})
        with open(os.path.join(folder, 'aitk_meta.yaml'), 'w') as handle:
            yaml.dump(meta, handle)
        process = SimpleNamespace(
            accelerator=SimpleNamespace(is_main_process=True),
            network_config=None,
            train_config=SimpleNamespace(start_step=None),
            save_root=self.root,
            step_num=0,
            start_step=0,
            epoch_num=0,
        )
        with mock.patch('jobs.process.BaseSDTrainProcess.print_acc'):
            BaseSDTrainProcess.load_training_state_from_metadata(process, folder)
        self.assertEqual(process.step_num, 3000)
        self.assertEqual(process.epoch_num, 4)
        self.assertTrue(os.path.isdir(os.path.join(self.root, 'run_000003000')))
        self.assertTrue(os.path.isdir(folder))


if __name__ == '__main__':
    unittest.main()
