import { parseFrameRate, resolveDurationFrames, probeFilmTiming } from './film-timing';

describe('film timing', () => {
  it('帧率只认真实比值：0/0、空串、非数字都不可信', () => {
    expect(parseFrameRate('30/1')).toBe(30);
    expect(parseFrameRate('24000/1001')).toBeCloseTo(23.976, 3);
    expect(parseFrameRate('25')).toBe(25);
    expect(parseFrameRate('0/0')).toBeNull();
    expect(parseFrameRate('')).toBeNull();
    expect(parseFrameRate('abc')).toBeNull();
    expect(parseFrameRate(undefined)).toBeNull();
  });

  it('帧数优先用容器里的 nb_frames，缺失才用时长换算', () => {
    expect(resolveDurationFrames({ nb_frames: '900', duration: '30' }, 30)).toBe(900);
    expect(resolveDurationFrames({ duration: '10' }, 30)).toBe(300);
    expect(resolveDurationFrames({ nb_frames: '0', duration: '2' }, 25)).toBe(50);
    expect(resolveDurationFrames({}, 30)).toBeNull();
    expect(resolveDurationFrames({ duration: '0' }, 30)).toBeNull();
  });

  it('探测不到成片时返回 null，不拿猜的时长去铺底', async () => {
    await expect(
      probeFilmTiming('D:/definitely-missing-film.mp4'),
    ).resolves.toBeNull();
  });

  it('取消时原样上抛，不吞成 null', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(probeFilmTiming('D:/definitely-missing-film.mp4', controller.signal)).rejects.toThrow(
      'cancelled',
    );
  });
});
