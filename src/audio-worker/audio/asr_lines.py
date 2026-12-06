"""Run the vendored Whisper loopback check over narration audio.

The backend sends one line per scene narration with the text that was actually sent to TTS; this
script decodes each line's audio to wav (the whole file, or one frame window of a shared film),
hands the batch to vendor/lemo-opuscar/tts/asr_check.py and turns its console report into JSON.
asr_check.py exits 1 both for "some lines differ" and for a missing faster-whisper, so the report
line (not the exit code) decides whether the check ran at all.

zh lines that fail the character comparison get a second opinion from pinyin_check: Whisper picks
homophones freely, and a homophone is not a narration defect. Numbers stay strict either way.
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

from pinyin_check import load_asr_check, pinyin_compare

REPORT = re.compile(r'^(OK|DIFF)\s+(\S+)\s+\|\s+(.*)$')
SUMMARY = re.compile(r'^mismatches:\s+(\d+)\s+\(lang=([^,]+),\s*model=(.+)\)\s*$')


class AsrError(RuntimeError):
    pass


def decode(ffmpeg, source, target, start=None, duration=None):
    command = [ffmpeg, '-v', 'error', '-y']
    if start is not None:
        command += ['-ss', f'{start:.3f}']
    if duration is not None:
        command += ['-t', f'{duration:.3f}']
    command += ['-i', str(source), '-vn', '-ac', '1', '-c:a', 'pcm_s16le', str(target)]
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        raise AsrError(f'cannot decode {source}: {(result.stderr or "").strip()[-500:]}')


def parse_report(stdout, want_by_id):
    lines = []
    summary = None
    for raw in stdout.splitlines():
        line = raw.rstrip()
        match = SUMMARY.match(line.strip())
        if match:
            summary = {'mismatches': int(match.group(1)), 'lang': match.group(2), 'model': match.group(3)}
            continue
        report = REPORT.match(line)
        if not report:
            continue
        status, line_id, rest = report.groups()
        want = want_by_id.get(line_id, '')
        got, why = rest, ''
        marker = f'{want} → '
        if want and rest.startswith(marker):
            got = rest[len(marker):]
        else:
            got = rest.split(' → ', 1)[1] if ' → ' in rest else rest
        tail = re.search(r'\s{2,}\((.*)\)$', got)
        if tail:
            why = tail.group(1)
            got = got[: tail.start()]
        lines.append({'id': line_id, 'want': want, 'got': got.strip(), 'ok': status == 'OK', 'why': why})
    return lines, summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--job', required=True)
    parser.add_argument('--result', required=True)
    parser.add_argument('--workdir', required=True)
    parser.add_argument('--asr-check', required=True)
    parser.add_argument('--ffmpeg', required=True)
    parser.add_argument('--python', default=sys.executable)
    args = parser.parse_args()

    job = json.loads(Path(args.job).read_text(encoding='utf-8'))
    workdir = Path(args.workdir).resolve()
    asr_check = Path(args.asr_check).resolve()
    voices = workdir / 'voices'
    voices.mkdir(parents=True, exist_ok=True)

    for line in job['lines']:
        decode(args.ffmpeg, line['path'], voices / f"{line['id']}.wav", line.get('startSec'), line.get('durationSec'))

    lines_file = workdir / 'lines.json'
    lines_file.write_text(
        json.dumps([{'id': line['id'], 'text': line['text']} for line in job['lines']], ensure_ascii=False),
        encoding='utf-8',
    )

    threshold = job.get('threshold', 0.92)
    command = [
        args.python, str(asr_check), str(lines_file), str(voices),
        '--lang', job.get('lang', 'zh'), '--threshold', str(threshold),
    ]
    if job.get('model'):
        command += ['--model', job['model']]

    run = subprocess.run(command, capture_output=True, text=True, cwd=str(workdir))
    parsed, summary = parse_report(run.stdout or '', {line['id']: line['text'] for line in job['lines']})
    if summary is None:
        raise AsrError(
            f'asr_check.py did not report (exit {run.returncode}): '
            f'{((run.stderr or "") + (run.stdout or "")).strip()[-1200:]}'
        )

    pinyin_applied = 0
    if summary['lang'] == 'zh' and any(not line['ok'] for line in parsed):
        try:
            from pypinyin import lazy_pinyin
        except ImportError as error:
            raise AsrError(
                'pypinyin is missing: the zh loopback gate needs it to tell homophones from real '
                'narration defects (pip install pypinyin)'
            ) from error
        module = load_asr_check(asr_check)
        for line in parsed:
            if line['ok']:
                continue
            ok, why = pinyin_compare(module, line['want'], line['got'], threshold, lazy_pinyin)
            line['pinyin'] = {'ok': ok, 'why': why}
            pinyin_applied += 1

    for line in parsed:
        line['passed'] = line['ok'] or bool(line.get('pinyin', {}).get('ok'))

    unparsed = [line['id'] for line in job['lines'] if line['id'] not in {p['id'] for p in parsed}]
    mismatches = sum(1 for line in parsed if not line['passed']) + len(unparsed)

    result = {
        'jobId': job['jobId'],
        'lang': summary['lang'],
        'model': summary['model'],
        'threshold': threshold,
        'mismatches': mismatches,
        'passed': mismatches == 0,
        'pinyin': {'applied': pinyin_applied},
        'lines': parsed,
        'unparsedLines': unparsed,
    }
    Path(args.result).write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding='utf-8')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:  # noqa: BLE001 - the server turns this into a failed job
        sys.stderr.write(f'asr_lines: {type(error).__name__}: {error}\n')
        sys.exit(1)
