"""Build the film soundtrack: narration (from the film's own audio track) + procedural music + foley,
ducked under the narration, then mastered through the vendored mux.sh audio chain.

Contract (see src/job-schema.ts):
  --job            resolved audio job (absolute paths)
  --result         JSON result written here
  --workdir        scratch directory owned by the worker
  --mux            vendored mux.sh
  --ffmpeg/--ffprobe/--sh
  --master-target  JSON {"lufs","truePeakDb","lra"} read from mux.sh by the server

Sound keys are closed sets: motion presets (8) and transform primitives (15). A key that is not in
the tables makes no sound, which is reported per cue and is not an error.
"""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.ndimage import maximum_filter1d, uniform_filter1d

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'vendor' / 'lemo-opuscar' / 'audio'))

import sfx as S  # noqa: E402
import pluck as P  # noqa: E402

SR = S.SR

BED_SCALE = ['C4', 'D4', 'E4', 'G4', 'A4', 'C5', 'D5', 'E5']
BED_PATTERN = [0, 2, 4, 2, 5, 4, 2, 4]
ACCENT_SCALE = ['C5', 'D5', 'E5', 'G5', 'A5', 'C6']
ACCENT_PATTERN = [0, 2, 4, 3, 2, 4]

MUSIC_BELOW_SPEECH_DB = -18.0
FOLEY_PEAK_RATIO = 0.35
MUSIC_DUCK_DB = -9.0
FOLEY_DUCK_DB = -4.0
LIMIT_CEIL = 0.95
ONSET_RELATIVE_THRESHOLD = 0.1
MASK_RELATIVE_PEAK = 0.5
PRE_ROLL_SEC = 0.1

# Motion presets (choreography.MOTION_PRESETS) → foley.
MOTION_SFX = {
    'focus-ring': lambda: S.click(pitch=1.2, v=0.5),
    'spring-pop': lambda: S.pop(v=0.7),
    'trace-on': lambda: S.whoosh(d=0.3, v=0.45),
    'stagger': lambda: S.clack(pitch=1.1, v=0.5),
    'swell': lambda: S.whoosh(d=0.6, v=0.5),
    'orbit': lambda: S.whoosh(d=0.5, v=0.4),
    'camera-push': lambda: S.rumble(d=0.8, v=0.35),
    'fade-rise': lambda: S.step(v=0.6),
}

# Transform primitives (transform-primitives.TRANSFORM_PRIMITIVES) → foley.
PRIMITIVE_SFX = {
    'grow': lambda: S.whoosh(d=0.6, v=0.5),
    'shrink': lambda: S.whoosh(d=0.35, v=0.45),
    'stretch': lambda: S.creak(v=0.5),
    'compress': lambda: S.thump(v=0.7, f=60),
    'break': lambda: S.crash(v=0.45),
    'split': lambda: S.clack(pitch=1.3, v=0.6),
    'merge': lambda: S.pop(v=0.6),
    'flow': lambda: S.whoosh(d=0.7, v=0.45),
    'fall': lambda: S.thump(v=0.8, f=55),
    'rise': lambda: S.whoosh(d=0.45, v=0.45),
    'rotate': lambda: S.whoosh(d=0.5, v=0.4),
    'pour': lambda: S.whoosh(d=0.8, v=0.5),
    'melt': lambda: S.rumble(d=1.0, v=0.35),
    'emit': lambda: S.ding(v=0.5),
    'bounce': lambda: S.pop(v=0.8),
}

SCENE_SFX = lambda: S.whoosh(d=0.4, v=0.5)  # noqa: E731


class MixError(RuntimeError):
    pass


def require_finite(stage, array):
    """A mastered stem must be finite end to end: NaN/Inf would silently become a corrupt master
    (and an unparseable result JSON), so the first bad sample fails the job with its stage."""
    if np.isfinite(array).all():
        return
    bad = np.argwhere(~np.isfinite(array))
    first = tuple(int(value) for value in bad[0])
    raise MixError(f'{stage} has {len(bad)} non-finite sample(s), first at {first}')


def place_checked(buffer, sound, at_sec, label, gain=1.0, pan=0.0):
    require_finite(label, sound)
    place(buffer, sound, at_sec, gain, pan)


def run(cmd, **kwargs):
    result = subprocess.run(cmd, capture_output=True, text=True, **kwargs)
    if result.returncode != 0:
        raise MixError(f'{cmd[0]} failed ({result.returncode}): {(result.stderr or "").strip()[-1500:]}')
    return result


def probe_duration(ffprobe, path):
    out = run([ffprobe, '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(path)]).stdout
    try:
        value = float(out.strip().splitlines()[0])
    except (IndexError, ValueError):
        return None
    return value if np.isfinite(value) and value > 0 else None


def probe_stream(ffprobe, path, stream):
    out = run([
        ffprobe, '-v', 'error', '-select_streams', stream, '-show_entries',
        'stream=codec_name,nb_frames,duration', '-of', 'json', str(path),
    ]).stdout
    try:
        streams = json.loads(out).get('streams') or []
    except json.JSONDecodeError:
        return {}
    return streams[0] if streams else {}


def extract_narration(ffmpeg, video, samples, warnings):
    cmd = [ffmpeg, '-v', 'error', '-i', str(video), '-vn', '-ac', '2', '-ar', str(SR), '-f', 'f32le', '-']
    try:
        raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    except (subprocess.CalledProcessError, OSError) as error:
        detail = getattr(error, 'stderr', b'') or b''
        warnings.append(f'narration extraction failed ({error}); the mix has no narration: {detail.decode("utf-8", "replace")[-300:]}')
        return np.zeros((samples, 2))
    audio = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)
    if len(audio) < samples:
        audio = np.vstack([audio, np.zeros((samples - len(audio), 2))])
    return audio[:samples]


def tempo_from_cues(cues, fps):
    frames = sorted({c['frame'] for c in cues if c['kind'] == 'beat'})
    if len(frames) < 2:
        return 0.6
    gaps = np.diff(np.array(frames, dtype=np.float64)) / fps
    gaps = gaps[gaps > 0.05]
    if gaps.size == 0:
        return 0.6
    return float(np.clip(np.median(gaps), 0.4, 1.2))


def bed_notes(scenes, tempo, fps, duration_sec):
    if not scenes:
        scenes = [{'startFrame': 0, 'durationFrames': int(round(duration_sec * fps))}]
    notes = []
    for scene_index, scene in enumerate(scenes):
        start = scene['startFrame'] / fps
        end = min(duration_sec, (scene['startFrame'] + scene['durationFrames']) / fps)
        t = start
        step = 0
        while t < end - 1e-6:
            degree = BED_PATTERN[(scene_index * 3 + step) % len(BED_PATTERN)]
            notes.append({'at': t, 'pitch': BED_SCALE[degree], 'vel': 0.62 if step == 0 else 0.5})
            t += tempo
            step += 1
    return notes


def stereo(samples):
    return np.zeros((samples, 2))


def onset_offset(sound):
    """Samples before the sound becomes audible (10% of its own peak). Slow attacks such as the
    whoosh envelope rise for ~100 ms; placing the buffer start on the cue would make the audible
    onset late, so every sound is shifted by its own attack time."""
    peak = float(np.abs(sound).max()) if len(sound) else 0.0
    if peak <= 0:
        return 0
    return int(np.argmax(np.abs(sound) >= ONSET_RELATIVE_THRESHOLD * peak))


def place(buffer, sound, at_sec, gain=1.0, pan=0.0):
    S.add(buffer, sound, at_sec - onset_offset(sound) / SR, gain, pan)


def duck_gain(narration_mono, depth_db):
    floor = 10 ** (depth_db / 20)
    window = max(1, int(0.03 * SR))
    # 滑动均值在数学上非负，但 uniform_filter1d 用累加器做减法，静音段会留下 -1e-16 量级的
    # 抵消残差；直接开方会把这些残差变成 NaN，再经 percentile 传染到整条增益曲线。
    mean = np.maximum(uniform_filter1d(narration_mono ** 2, size=window, mode='nearest'), 0.0)
    rms = np.sqrt(mean)
    reference = float(np.percentile(rms, 95)) if rms.size else 0.0
    if reference <= 1e-6:
        return np.ones_like(narration_mono)
    level = np.clip(rms / reference, 0.0, 1.0)
    held = maximum_filter1d(level, size=max(1, int(0.15 * SR)), mode='nearest')
    smoothed = uniform_filter1d(held, size=max(1, int(0.05 * SR)), mode='nearest')
    # 同样的残差会让 smoothed 略微越界；闪避只降不升，契约按精确区间收口。
    return np.clip(1.0 - (1.0 - floor) * smoothed, floor, 1.0)


def measure_onset(stem_mono, expected, length, fps):
    post_end = min(len(stem_mono), expected + max(length, int(0.1 * SR)))
    post = np.abs(stem_mono[expected:post_end])
    peak = float(post.max()) if post.size else 0.0
    if peak < 1e-4:
        return {'audible': False}
    pre_start = max(0, expected - int(PRE_ROLL_SEC * SR))
    pre = np.abs(stem_mono[pre_start:expected])
    if pre.size and float(pre.max()) >= MASK_RELATIVE_PEAK * peak:
        return {'audible': True, 'masked': True, 'peak': peak}
    threshold = ONSET_RELATIVE_THRESHOLD * peak
    first = int(np.argmax(post >= threshold))
    onset = expected + first
    return {
        'audible': True,
        'masked': False,
        'peak': peak,
        'onsetSample': onset,
        'deviationMs': round((onset - expected) / SR * 1000, 2),
        'deviationFrames': round((onset - expected) / SR * fps, 3),
    }


def master(ffmpeg, sh, mux, workdir, mix_wav, fps, duration_sec):
    proxy = workdir / 'proxy.mp4'
    run([
        ffmpeg, '-y', '-v', 'error', '-f', 'lavfi', '-i', f'color=c=black:s=160x90:r={fps}',
        '-t', f'{duration_sec:.6f}', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        str(proxy),
    ])
    mastered = workdir / 'mastered.mp4'
    result = run([sh, str(mux), str(proxy), str(mix_wav), str(mastered), str(fps), '0'])
    measured = {}
    for line in (result.stdout or '').splitlines():
        for key, name in (('I:', 'measuredLufs'), ('LRA:', 'measuredLra'), ('Peak:', 'measuredTruePeakDb')):
            if line.strip().startswith(key):
                try:
                    measured[name] = float(line.split(':', 1)[1].split()[0])
                except (IndexError, ValueError):
                    pass
    notes = [line.strip() for line in (result.stderr or '').splitlines() if line.strip()]
    return mastered, measured, notes


def video_stream_md5(ffmpeg, path):
    out = run([ffmpeg, '-v', 'error', '-i', str(path), '-map', '0:v:0', '-c', 'copy', '-f', 'md5', '-']).stdout
    return out.strip().replace('MD5=', '')


def compose_credits(music_enabled, foley_enabled):
    """逐片 CREDITS：只声明这一片真的用上的东西。配乐/拟音关掉时不能还写着"已合成"，
    母带链路始终会跑，所以代码署名恒在。"""
    lines = []
    if music_enabled:
        lines.append('Music is synthesised at render time (no third-party recordings).')
    if foley_enabled:
        lines.append('Foley is synthesised at render time (no third-party recordings).')
    lines.append(
        'Synthesis and mastering code: Lemo-Opuscar (MIT) — '
        'see src/audio-worker/vendor/lemo-opuscar/NOTICE.txt.'
    )
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--job', required=True)
    parser.add_argument('--result', required=True)
    parser.add_argument('--workdir', required=True)
    parser.add_argument('--mux', required=True)
    parser.add_argument('--ffmpeg', required=True)
    parser.add_argument('--ffprobe', required=True)
    parser.add_argument('--sh', default=os.environ.get('AUDIO_WORKER_SH', 'sh'))
    parser.add_argument('--master-target', required=True)
    args = parser.parse_args()

    job = json.loads(Path(args.job).read_text(encoding='utf-8'))
    workdir = Path(args.workdir)
    fps = int(job['fps'])
    video = Path(job['video']['path'])
    output = Path(job['output']['path'])
    target = json.loads(args.master_target)
    warnings = []

    probed = probe_duration(args.ffprobe, video)
    duration_sec = probed if probed else job['durationFrames'] / fps
    if probed and abs(probed - job['durationFrames'] / fps) > 0.25:
        warnings.append(f'film is {probed:.3f}s but the cue sheet says {job["durationFrames"] / fps:.3f}s')
    samples = int(round(duration_sec * SR))
    if samples <= 0:
        raise MixError(f'film timeline is empty (duration {duration_sec}s); nothing to mix')
    output.parent.mkdir(parents=True, exist_ok=True)

    narration = extract_narration(args.ffmpeg, video, samples, warnings)
    require_finite('narration decoded from the film audio track', narration)
    narration_mono = narration.mean(axis=1)

    cues = sorted(job.get('cues') or [], key=lambda c: (c['frame'], c['kind'], c['key']))
    music_enabled = bool(job.get('music', {}).get('enabled'))
    foley_enabled = bool(job.get('foley', {}).get('enabled'))

    music = stereo(samples)
    foley = stereo(samples)
    placed = []
    accent_index = 0
    for cue in cues:
        at = cue['frame'] / fps
        sounds = []
        if cue['kind'] == 'scene':
            if foley_enabled:
                sound = SCENE_SFX()
                place_checked(foley, sound, at, f"scene cue {cue['frame']} whoosh", 1.0, 0.0)
                sounds.append({'source': 'foley', 'name': 'whoosh', 'length': len(sound)})
            else:
                sounds.append({'source': 'foley', 'name': None, 'skipped': 'foley-disabled'})
        elif cue['kind'] == 'beat':
            if music_enabled:
                pitch = ACCENT_SCALE[ACCENT_PATTERN[accent_index % len(ACCENT_PATTERN)]]
                accent_index += 1
                sound = P.pluck('music_box', pitch, dur=1.2, vel=0.7)
                place_checked(music, sound, at, f"beat cue {cue['frame']} accent {pitch}", 1.0, 0.0)
                sounds.append({'source': 'music', 'name': f'music_box:{pitch}', 'length': len(sound)})
            else:
                sounds.append({'source': 'music', 'name': None, 'skipped': 'music-disabled'})
            factory = MOTION_SFX.get(cue['key'])
            if factory is None:
                sounds.append({'source': 'foley', 'name': None, 'skipped': 'unmapped-key'})
            elif foley_enabled:
                sound = factory()
                place_checked(foley, sound, at, f"beat cue {cue['frame']} motion {cue['key']}", 1.0, 0.0)
                sounds.append({'source': 'foley', 'name': cue['key'], 'length': len(sound)})
            else:
                sounds.append({'source': 'foley', 'name': None, 'skipped': 'foley-disabled'})
        else:
            factory = PRIMITIVE_SFX.get(cue['key'])
            if factory is None:
                sounds.append({'source': 'foley', 'name': None, 'skipped': 'unmapped-key'})
            elif foley_enabled:
                sound = factory()
                place_checked(foley, sound, at, f"action cue {cue['frame']} primitive {cue['key']}", 1.0, 0.0)
                sounds.append({'source': 'foley', 'name': cue['key'], 'length': len(sound)})
            else:
                sounds.append({'source': 'foley', 'name': None, 'skipped': 'foley-disabled'})
        placed.append({'cue': cue, 'at': at, 'sounds': sounds})

    tempo = tempo_from_cues(cues, fps)
    notes = bed_notes(job.get('scenes') or [], tempo, fps, duration_sec) if music_enabled else []
    for note in notes:
        sound = P.pluck('kalimba', note['pitch'], dur=max(0.4, tempo * 1.5), vel=note['vel'])
        place_checked(music, sound, note['at'], f"bed note {note['pitch']} at {note['at']:.3f}s", 1.0, 0.0)

    require_finite('music stem after placement', music)
    require_finite('foley stem after placement', foley)

    narration_peak = float(np.abs(narration_mono).max()) if samples else 0.0
    active = narration_mono[np.abs(narration_mono) > 0.02 * narration_peak] if narration_peak > 0 else np.array([])
    narration_rms = float(np.sqrt(np.mean(active ** 2))) if active.size else 0.0
    if narration_rms <= 1e-5:
        warnings.append('no narration energy in the film audio track; music and foley use a fallback reference level')
        narration_rms, narration_peak = 0.05, 0.3

    music_mono = music.mean(axis=1)
    music_rms = float(np.sqrt(np.mean(music_mono ** 2)))
    music_gain = 1.0
    if music_enabled and music_rms > 1e-9:
        music_gain = (narration_rms * 10 ** (MUSIC_BELOW_SPEECH_DB / 20)) / music_rms
        music *= music_gain
        require_finite(f'music stem after level matching (gain {music_gain:.6g})', music)

    foley_peak = float(np.abs(foley).max())
    foley_gain = 1.0
    if foley_enabled and foley_peak > 1e-9:
        foley_gain = (narration_peak * FOLEY_PEAK_RATIO) / foley_peak
        foley *= foley_gain
        require_finite(f'foley stem after level matching (gain {foley_gain:.6g})', foley)

    music_duck = duck_gain(narration_mono, MUSIC_DUCK_DB)
    foley_duck = duck_gain(narration_mono, FOLEY_DUCK_DB)
    require_finite('music ducking gain', music_duck)
    require_finite('foley ducking gain', foley_duck)
    music *= music_duck[:, None]
    foley *= foley_duck[:, None]
    stem = music + foley
    stem_mono = stem.mean(axis=1)
    require_finite('music + foley stem', stem)

    mix = narration + stem
    require_finite('mix before limiting', mix)
    for channel in range(2):
        mix[:, channel] = S.limit(mix[:, channel], ceil=LIMIT_CEIL)
    require_finite('mix after limiting', mix)

    mix_wav = workdir / 'mix.wav'
    stem_wav = workdir / 'stem.wav'
    sf.write(str(mix_wav), mix, SR, subtype='PCM_24')
    sf.write(str(stem_wav), stem, SR, subtype='PCM_24')

    cue_report = []
    for entry in placed:
        cue = entry['cue']
        lengths = [s['length'] for s in entry['sounds'] if s.get('length')]
        record = {
            'frame': cue['frame'],
            'kind': cue['kind'],
            'key': cue['key'],
            'sounds': [{k: v for k, v in s.items() if k != 'length'} for s in entry['sounds']],
        }
        if not lengths:
            record['skipped'] = 'no-sound'
        else:
            expected = int(round(entry['at'] * SR))
            record['measurement'] = measure_onset(stem_mono, expected, max(lengths), fps)
        cue_report.append(record)

    mastered, measured, mux_notes = master(
        args.ffmpeg, args.sh, args.mux, workdir, mix_wav, fps, duration_sec,
    )
    warnings.extend(mux_notes)

    before_md5 = video_stream_md5(args.ffmpeg, video)
    temp_output = output.with_name(f'{output.stem}.audio-stack.tmp{output.suffix or ".mp4"}')
    run([
        args.ffmpeg, '-y', '-v', 'error', '-i', str(video), '-i', str(mastered),
        '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', str(temp_output),
    ])
    after_md5 = video_stream_md5(args.ffmpeg, temp_output)
    if before_md5 != after_md5:
        temp_output.unlink(missing_ok=True)
        raise MixError(f'video stream changed while mastering ({before_md5} → {after_md5}); refusing to publish')
    os.replace(temp_output, output)

    credits = compose_credits(music_enabled, foley_enabled)
    (workdir / 'cues.json').write_text(json.dumps(cue_report, ensure_ascii=False, indent=1, allow_nan=False), encoding='utf-8')

    deviations = [
        abs(c['measurement']['deviationFrames'])
        for c in cue_report
        if c.get('measurement', {}).get('audible') and not c['measurement'].get('masked')
    ]
    result = {
        'jobId': job['jobId'],
        'durationSec': round(duration_sec, 4),
        'fps': fps,
        'output': {'path': str(output), 'bytes': output.stat().st_size},
        'video': {
            'streamMd5Before': before_md5,
            'streamMd5After': after_md5,
            'unchanged': before_md5 == after_md5,
            **probe_stream(args.ffprobe, output, 'v:0'),
        },
        'audio': probe_stream(args.ffprobe, output, 'a:0'),
        'mastering': {
            'targetLufs': target.get('lufs'),
            'targetTruePeakDb': target.get('truePeakDb'),
            'targetLra': target.get('lra'),
            **measured,
        },
        'music': {
            'enabled': music_enabled,
            'notes': len(notes),
            'accents': accent_index,
            'tempoSec': round(tempo, 4),
            'gain': round(music_gain, 6),
            'duckDb': MUSIC_DUCK_DB,
        },
        'foley': {
            'enabled': foley_enabled,
            'sounds': sum(1 for entry in placed for s in entry['sounds'] if s.get('length')),
            'gain': round(foley_gain, 6),
            'duckDb': FOLEY_DUCK_DB,
        },
        'levels': {
            'narrationRms': round(narration_rms, 6),
            'narrationPeak': round(narration_peak, 6),
            'musicRms': round(float(np.sqrt(np.mean(music.mean(axis=1) ** 2))), 6),
            'stemRms': round(float(np.sqrt(np.mean(stem_mono ** 2))), 6),
            'stemPeak': round(float(np.abs(stem).max()), 6),
        },
        'cues': cue_report,
        'cueSummary': {
            'total': len(cue_report),
            'measured': len(deviations),
            'skipped': sum(1 for c in cue_report if c.get('skipped')),
            'masked': sum(1 for c in cue_report if c.get('measurement', {}).get('masked')),
            'silent': sum(1 for c in cue_report if c.get('measurement', {}).get('audible') is False),
            'maxAbsDeviationFrames': max(deviations) if deviations else None,
        },
        'credits': credits,
        'warnings': warnings,
    }
    Path(args.result).write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding='utf-8')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:  # noqa: BLE001 - the server turns this into a failed job
        sys.stderr.write(f'build_mix: {type(error).__name__}: {error}\n')
        sys.exit(1)
