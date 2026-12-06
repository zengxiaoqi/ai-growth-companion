"""build_mix 的不变量回归测试（运行：python -m unittest discover -s audio）。"""
import unittest

import numpy as np
from scipy.ndimage import uniform_filter1d

import build_mix as B

SR = B.SR


def narration_with_silent_tail():
    """一段响亮语音后接绝对静音：静音段上平方的滑动均值数学上恒为 0，但 uniform_filter1d
    的累加器会在这里留下负残差——真实成片的旁白轨就是这样把 duck 增益整条变成 NaN 的。"""
    rng = np.random.default_rng(0)
    return np.concatenate([rng.standard_normal(SR) * 0.3, np.zeros(SR * 2)])


class DuckGainTest(unittest.TestCase):
    def test_running_mean_leaves_negative_residue_in_silence(self):
        mean = uniform_filter1d(
            narration_with_silent_tail() ** 2, size=int(0.03 * SR), mode='nearest'
        )
        self.assertLess(mean.min(), 0.0)

    def test_duck_gain_stays_finite_and_bounded(self):
        mono = narration_with_silent_tail()
        for depth in (B.MUSIC_DUCK_DB, B.FOLEY_DUCK_DB):
            gain = B.duck_gain(mono, depth)
            self.assertTrue(np.isfinite(gain).all())
            self.assertGreaterEqual(gain.min(), 10 ** (depth / 20) - 1e-12)
            self.assertLessEqual(gain.max(), 1.0)

    def test_silence_keeps_full_gain(self):
        gain = B.duck_gain(narration_with_silent_tail(), B.MUSIC_DUCK_DB)
        self.assertTrue(np.allclose(gain[int(1.5 * SR):], 1.0))


class RequireFiniteTest(unittest.TestCase):
    def test_reports_stage_and_first_bad_sample(self):
        array = np.zeros((4, 2))
        array[2, 1] = np.nan
        with self.assertRaises(B.MixError) as caught:
            B.require_finite('music stem after placement', array)
        message = str(caught.exception)
        self.assertIn('music stem after placement', message)
        self.assertIn('(2, 1)', message)

    def test_accepts_finite_input(self):
        B.require_finite('music stem after placement', np.zeros((4, 2)))


class ComposeCreditsTest(unittest.TestCase):
    """逐片 CREDITS 随成片交付：声明的必须等于这一片真的合成过的东西。"""

    def test_declares_only_what_ran(self):
        both = B.compose_credits(True, True)
        self.assertIn('Music is synthesised', both)
        self.assertIn('Foley is synthesised', both)

        music_only = B.compose_credits(True, False)
        self.assertIn('Music is synthesised', music_only)
        self.assertNotIn('Foley is synthesised', music_only)

        foley_only = B.compose_credits(False, True)
        self.assertNotIn('Music is synthesised', foley_only)
        self.assertIn('Foley is synthesised', foley_only)

    def test_code_attribution_always_present(self):
        for music in (True, False):
            for foley in (True, False):
                credits = B.compose_credits(music, foley)
                self.assertIn('Lemo-Opuscar (MIT)', credits)
                self.assertIn('NOTICE.txt', credits)
                self.assertTrue(credits.endswith('\n'))

    def test_no_synthesis_claim_when_both_disabled(self):
        credits = B.compose_credits(False, False)
        self.assertNotIn('synthesised at render time', credits)
