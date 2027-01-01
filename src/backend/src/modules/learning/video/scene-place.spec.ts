import { findScenePlaceRule, inferScenePlaceName, SCENE_PLACES } from './scene-place';

describe('scene place names from scene text', () => {
  it('reads the place the narration actually names', () => {
    expect(inferScenePlaceName('海边沙滩上，小海发现了一只海星。')).toBe('海边沙滩');
    expect(inferScenePlaceName(['小海星', '它住在海底的珊瑚礁里'])).toBe('海底');
    expect(inferScenePlaceName('农场的鸡舍里')).toBe('农场');
    expect(inferScenePlaceName('月亮和星星挂在太空里')).toBe('太空');
    expect(inferScenePlaceName('妈妈在厨房里煮汤')).toBe('厨房');
  });

  it('is a general domain rule, not a per-course mapping', () => {
    // 同一个动物在不同地点：地点名跟着文本走，不跟着角色走。
    expect(inferScenePlaceName('小熊走到沙滩上')).toBe('海边沙滩');
    expect(inferScenePlaceName('小熊在雪地里打滚')).toBe('雪地');
    expect(inferScenePlaceName('小熊回到家')).toBeNull();
  });

  it('prefers the more specific place when one sentence names two', () => {
    // 海边在海底之上，沙滩又是海边的一部分（与 video/scene-venue.ts 同一条理由）。
    expect(inferScenePlaceName('海边的沙滩上有贝壳')).toBe('海边沙滩');
    expect(inferScenePlaceName('海底的礁石旁有一片沙滩')).toBe('海底');
  });

  it('never guesses from time of day, generic wording or single characters', () => {
    expect(inferScenePlaceName('晚上，小海抬头看星星')).toBeNull();
    expect(inferScenePlaceName('小海有五条腕')).toBeNull();
    expect(inferScenePlaceName('请跟着老师一起观察')).toBeNull();
    expect(inferScenePlaceName('')).toBeNull();
    expect(inferScenePlaceName([])).toBeNull();
  });

  it('matches English scene descriptions on word boundaries only', () => {
    expect(inferScenePlaceName('a starfish lying on the beach')).toBe('海边沙滩');
    expect(inferScenePlaceName('underwater coral reef')).toBe('海底');
    expect(inferScenePlaceName('a cheerful bear waving')).toBeNull();
    // 英文按词边界：画面描述里的 respond / underscore 不能凭空变成池塘和海岸。
    expect(inferScenePlaceName('the bear will respond with a smile')).toBeNull();
    expect(inferScenePlaceName('highlight the underscore of the title')).toBeNull();
  });

  it('does not take over places that already have a better picture', () => {
    // 森林/草原/河边有作者画好的场景图；公园/教室由渲染层场地世界负责。
    // 推断只补缺：这些地点从文本里读出来也不声明，否则每节课都要重画/换成占位。
    for (const owned of SCENE_PLACES.filter((place) => place.ownedBy)) {
      expect(inferScenePlaceName(owned.keywords.join(' '))).toBeNull();
      // 但显式声明这个名字时仍能反查到（复用既有场景图的唯一入口）。
      expect(findScenePlaceRule(owned.name)).toBe(owned);
    }
    expect(inferScenePlaceName('小朋友在公园里荡秋千')).toBeNull();
    expect(inferScenePlaceName('今天我们在教室里上课')).toBeNull();
  });

  it('maps library-covered places to the existing environment slot', () => {
    expect(findScenePlaceRule('森林')?.habitat).toBe('forest');
    expect(findScenePlaceRule('草原')?.habitat).toBe('grassland');
    expect(findScenePlaceRule('河边')?.habitat).toBe('river');
    // 库里从来没有的地点没有 habitat：只能按名字生成/明示缺图。
    expect(findScenePlaceRule('海边沙滩')?.habitat).toBeUndefined();
    expect(findScenePlaceRule('海底')?.habitat).toBeUndefined();
    expect(findScenePlaceRule('公园')?.habitat).toBeUndefined();
    expect(findScenePlaceRule('')).toBeUndefined();
  });

  it('keeps the vocabulary well-formed and ordered', () => {
    for (const place of SCENE_PLACES) {
      expect(place.name.length).toBeGreaterThan(1);
      expect(place.keywords.length).toBeGreaterThan(0);
      // 需要新画面的条目，自己的关键词必须指回自己（不能被更靠前的地点永远截胡）。
      if (!place.ownedBy) {
        expect(inferScenePlaceName(place.keywords.join(' '))).toBe(place.name);
      }
    }
    // 名字唯一：地点名同时是生成缓存键，重名会让两个地点共用一张图。
    expect(new Set(SCENE_PLACES.map((place) => place.name)).size).toBe(SCENE_PLACES.length);
  });
});
