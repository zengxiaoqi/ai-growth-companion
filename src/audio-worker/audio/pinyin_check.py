"""中文同音字二次判定：只放宽"字"，不放宽"数字"。

逐字比对会把 Whisper 的转写噪声当成旁白缺陷：它把「数轴」写成「树轴」、「到达」写成
「到打」，语音本身一个字都没错。中文旁白的正确性判据是"念出来的音节对不对"，不是
"ASR 选了哪个字"，所以对 zh 行再加一次按拼音比对。

数字仍走 vendored asr_check 的规则（值必须相等、漏掉或凭空多出都算失败），因为
"5 颗"听成"6 颗"是内容错误，不是同音字。只有单独的「一」保持 vendored 的例外
（它常常只是个普通词），此时按拼音参与比对。

这条判定只会把"逐字失败"改成"通过"，不会把"逐字通过"改成失败——拼音库把多音字
映射错时，最坏结果是继续判失败（保守），不会放行。
"""
import importlib.util


def load_asr_check(path):
    """把 vendored asr_check.py 当模块载入（它只在 __main__ 下跑 CLI）。"""
    spec = importlib.util.spec_from_file_location('asr_check_vendor', str(path))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def transliterate(asr_check, text, point_is_decimal, digit_by_digit, lazy_pinyin):
    """文本 → 拼音串；数字保持数字形式，好让 vendored 的数字规则继续生效。"""
    out, run = [], ''

    def flush():
        nonlocal run
        if run:
            out.append(' '.join(lazy_pinyin(run)))
            run = ''

    for token in asr_check.zh_tokens(text, point_is_decimal, digit_by_digit):
        if isinstance(token, str):
            run += token
            continue
        flush()
        out.append('yi' if token[3] else token[1])
    flush()
    return ' '.join(out)


def pinyin_compare(asr_check, want, got, threshold, lazy_pinyin):
    """(是否通过, 失败原因)。四种切分组合与 vendored compare 保持一致。"""
    last = (False, '')
    for digit_by_digit in (False, True):
        for point_is_decimal in (True, False):
            left = transliterate(asr_check, want, True, digit_by_digit, lazy_pinyin)
            right = transliterate(asr_check, got, point_is_decimal, not point_is_decimal, lazy_pinyin)
            ok, why = asr_check.compare(left, right, 'zh', threshold)
            if ok:
                return True, ''
            last = (ok, why)
    return last
