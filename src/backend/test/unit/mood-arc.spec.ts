import { resolveSceneMood } from '../../src/modules/learning/video/mood-arc';

describe('resolveSceneMood 情绪通道', () => {
  it('只有开心词：整幕开心，没有反转点', () => {
    expect(resolveSceneMood('小熊开心地拍手。', false)).toEqual({ mood: 'happy' });
  });

  it('只有难过词：整幕难过', () => {
    expect(resolveSceneMood('小熊低着头很难过。', false)).toEqual({ mood: 'sad' });
  });

  it('否定 + 正面词是负面证据："不开心""不高兴"不靠 SAD 词表登记', () => {
    expect(resolveSceneMood('小兔看起来有点不开心。', false)).toEqual({ mood: 'sad' });
    expect(resolveSceneMood('小熊有点不高兴。', false)).toEqual({ mood: 'sad' });
    // 换一个没写进任何词表的正面词，规则仍然成立
    expect(resolveSceneMood('小熊一点也不兴奋了。', false)).toEqual({ mood: 'sad' });
  });

  it('孤单也是难过：不用等"哭"字才认低落', () => {
    expect(resolveSceneMood('小熊独自拍球，身边没有朋友，有点孤单。', false)).toEqual({
      mood: 'sad',
    });
  });

  it('被否定的开心也是负面证据："快乐也变少了"不是笑脸', () => {
    expect(resolveSceneMood('独自玩，快乐好像也变少了。', false)).toEqual({ mood: 'sad' });
  });

  it('减量说法同样算否定："快乐好像少了一半"', () => {
    expect(resolveSceneMood('原来一个人玩，快乐好像少了一半。', false)).toEqual({ mood: 'sad' });
  });

  it('先孤单、后说快乐变少：整幕难过，不把反面句当反转点', () => {
    expect(resolveSceneMood('小熊有点孤单，快乐好像也变少了。', false)).toEqual({ mood: 'sad' });
  });

  it('沉默优先于情绪词', () => {
    expect(resolveSceneMood('小熊开心地一句话也不说。', true)).toEqual({ mood: 'sad' });
  });

  it('难过在前、开心在后：给出反转点，切点之后的旁白属于开心从句', () => {
    const narration = '小熊很难过，后来两个人一起分享，真开心。';
    const arc = resolveSceneMood(narration, false);
    expect(arc.mood).toBe('sad');
    expect(arc.moodFrom).toBeGreaterThan(0);
    expect(arc.moodFrom).toBeLessThan(1);
    // 切点必须落在"真开心"之后的那段旁白区间里，而不是随便一个比例
    expect(arc.moodFrom).toBeCloseTo(narration.indexOf('开心') / narration.length, 5);
  });

  it('开心在前、难过在后：以收尾的难过为准，不做双反转', () => {
    expect(resolveSceneMood('小熊开心地笑，后来却难过地哭了。', false)).toEqual({ mood: 'sad' });
  });

  it('没有显式情绪词：交给默认表情', () => {
    expect(resolveSceneMood('小熊把积木放进篮子里。', false)).toEqual({});
  });
});
