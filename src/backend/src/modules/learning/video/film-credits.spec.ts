import { filmCreditsPath, normalizeFilmCredits } from './film-credits';

describe('film credits', () => {
  it('与成片同目录同 basename，扩展名换成 .CREDITS.txt', () => {
    expect(filmCreditsPath('/storage/lesson-videos/abc123.mp4')).toBe(
      '/storage/lesson-videos/abc123.CREDITS.txt',
    );
  });

  it('compat 成片的 CREDITS 不覆盖原始渲染版的', () => {
    expect(filmCreditsPath('/storage/lesson-videos/abc123.compat.mp4')).toBe(
      '/storage/lesson-videos/abc123.compat.CREDITS.txt',
    );
  });

  it('非 .mp4 路径直接追加，不把扩展名拼进文件名中间', () => {
    expect(filmCreditsPath('/storage/lesson-videos/abc123')).toBe(
      '/storage/lesson-videos/abc123.CREDITS.txt',
    );
    expect(filmCreditsPath('/storage/lesson-videos/abc123.MP4')).toBe(
      '/storage/lesson-videos/abc123.CREDITS.txt',
    );
  });

  it('文本规范化：去首尾空白并保证以换行结尾', () => {
    expect(normalizeFilmCredits('  Music is synthesised.\n\n')).toBe('Music is synthesised.\n');
  });

  it('没有可用文本时返回 null（声音栈没跑过就不写 CREDITS）', () => {
    expect(normalizeFilmCredits(undefined)).toBeNull();
    expect(normalizeFilmCredits(null)).toBeNull();
    expect(normalizeFilmCredits('')).toBeNull();
    expect(normalizeFilmCredits('   \n ')).toBeNull();
    expect(normalizeFilmCredits({ text: 'x' })).toBeNull();
  });
});
