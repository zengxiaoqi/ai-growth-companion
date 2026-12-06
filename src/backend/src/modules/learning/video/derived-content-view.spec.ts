import {
  buildRenderedContentView,
  withRenderedContentView,
  RENDERED_VIDEO_LESSON_KEY,
  RENDERED_VISUAL_STORY_KEY,
} from './derived-content-view';

const renderPayload = () => ({
  __storyboard: { scenes: [{ title: '蒸发' }] },
  videoLesson: { title: '水循环 视频讲解', shots: [{ shot: '蒸发' }] },
  visualStory: { scenes: [{ scene: '蒸发', beats: [{ type: 'enter' }] }], style: 'colorful' },
});

describe('buildRenderedContentView', () => {
  it('只产出派生键，不带任何作者字段', () => {
    const view = buildRenderedContentView(renderPayload());

    expect(view).toEqual({
      generatedStoryboard: { scenes: [{ title: '蒸发' }] },
      [RENDERED_VIDEO_LESSON_KEY]: { title: '水循环 视频讲解', shots: [{ shot: '蒸发' }] },
      [RENDERED_VISUAL_STORY_KEY]: {
        scenes: [{ scene: '蒸发', beats: [{ type: 'enter' }] }],
        style: 'colorful',
      },
    });
    expect(Object.keys(view!)).not.toContain('videoLesson');
    expect(Object.keys(view!)).not.toContain('visualStory');
    expect(Object.keys(view!)).not.toContain('title');
  });

  it.each([
    ['没有分镜', { ...renderPayload(), __storyboard: undefined }],
    ['没有场景', { ...renderPayload(), visualStory: { scenes: [] } }],
    ['场景不是数组', { ...renderPayload(), visualStory: { scenes: 'nope' } }],
    ['payload 不是对象', null],
  ])('%s 时不写回', (_label, payload) => {
    expect(buildRenderedContentView(payload as any)).toBeNull();
  });

  it('缺少 videoLesson 时只写 visualStory 派生键', () => {
    const payload = renderPayload() as any;
    delete payload.videoLesson;

    const view = buildRenderedContentView(payload);

    expect(view).not.toHaveProperty(RENDERED_VIDEO_LESSON_KEY);
    expect(view).toHaveProperty(RENDERED_VISUAL_STORY_KEY);
  });
});

describe('withRenderedContentView', () => {
  const authored = {
    videoLesson: { title: '作者标题', shots: [{ shot: '作者镜头' }] },
    visualStory: { scenes: [{ scene: '作者场景' }] },
  };

  it('派生视图优先于作者字段', () => {
    const content = {
      id: 7,
      content: {
        ...authored,
        generatedStoryboard: { scenes: [] },
        [RENDERED_VIDEO_LESSON_KEY]: { title: '渲染标题', shots: [{ shot: '渲染镜头' }] },
        [RENDERED_VISUAL_STORY_KEY]: { scenes: [{ scene: '渲染场景' }] },
      },
    };

    const resolved = withRenderedContentView(content) as any;

    expect(resolved.content.videoLesson).toEqual({ title: '渲染标题', shots: [{ shot: '渲染镜头' }] });
    expect(resolved.content.visualStory).toEqual({ scenes: [{ scene: '渲染场景' }] });
    expect(resolved.id).toBe(7);
  });

  it('content 是 JSON 字符串时同样解析', () => {
    const content = {
      id: 8,
      content: JSON.stringify({
        ...authored,
        [RENDERED_VISUAL_STORY_KEY]: { scenes: [{ scene: '渲染场景' }] },
      }),
    };

    const resolved = withRenderedContentView(content) as any;

    expect(resolved.content.visualStory).toEqual({ scenes: [{ scene: '渲染场景' }] });
    expect(resolved.content.videoLesson).toEqual(authored.videoLesson);
  });

  it('没有派生视图时原样返回同一引用，且不改写入参', () => {
    const content = { id: 9, content: { ...authored } };

    expect(withRenderedContentView(content)).toBe(content);
    expect(content.content.videoLesson).toEqual(authored.videoLesson);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['没有 content 字段', { id: 10 }],
    ['content 不是对象', { id: 11, content: 'not json' }],
  ])('%s 时不抛错', (_label, content) => {
    expect(() => withRenderedContentView(content as any)).not.toThrow();
  });
});
