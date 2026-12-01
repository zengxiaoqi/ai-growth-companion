import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import StructuredLessonView from '@/components/StructuredLessonView';

const getContentMock = vi.fn();

vi.mock('@/services/api', () => ({
  default: {
    getContent: (...args: unknown[]) => getContentMock(...args),
    getLessonProgress: vi.fn(),
    completeLessonStep: vi.fn(),
  },
}));

function lessonWithSpeakStep(prompts: unknown[]) {
  return {
    id: 1,
    title: '会说谢谢',
    content: JSON.stringify({
      type: 'structured_lesson',
      version: 1,
      steps: [
        { id: 'read', label: '读', order: 1, module: { type: 'reading', reading: { text: '读一读' } } },
        {
          id: 'speak',
          label: '说',
          order: 2,
          module: {
            type: 'speaking',
            speaking: { goal: '练习大声说谢谢', warmup: '跟老师一起读', prompts },
            listening: { questions: ['别人帮了你应该说什么？'] },
          },
        },
      ],
    }),
  };
}

describe('StructuredLessonView speaking step', () => {
  it('renders prompt text from structured prompt objects without [object Object]', async () => {
    getContentMock.mockResolvedValue(
      lessonWithSpeakStep([
        { prompt: '同学借给你橡皮，你要说什么？', sampleAnswer: '谢谢你借我橡皮！' },
        { prompt: '妈妈帮你穿外套，你要说什么？', sampleAnswer: '谢谢妈妈！' },
      ]),
    );

    render(<StructuredLessonView contentId={1} onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /说/ }));

    expect(await screen.findByText(/同学借给你橡皮，你要说什么？/)).toBeInTheDocument();
    expect(screen.getByText(/妈妈帮你穿外套，你要说什么？/)).toBeInTheDocument();
    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
  });

  it('still renders plain string prompts', async () => {
    getContentMock.mockResolvedValue(
      lessonWithSpeakStep(['叔叔给你一颗糖，你要说什么？']),
    );

    render(<StructuredLessonView contentId={1} onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /说/ }));

    expect(await screen.findByText(/叔叔给你一颗糖，你要说什么？/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '看答案' })).toBeNull();
  });

  it('reveals sample answer and coach tip only after tapping 看答案', async () => {
    getContentMock.mockResolvedValue(
      lessonWithSpeakStep([
        {
          prompt: '同学借给你橡皮，你要说什么？',
          sampleAnswer: '谢谢你借我橡皮！',
          coachTip: '记得微笑看着对方',
        },
        { prompt: '妈妈帮你穿外套，你要说什么？', sampleAnswer: '谢谢妈妈！' },
      ]),
    );

    render(<StructuredLessonView contentId={1} onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /说/ }));

    expect(await screen.findByText(/同学借给你橡皮，你要说什么？/)).toBeInTheDocument();
    expect(screen.queryByText(/谢谢你借我橡皮！/)).toBeNull();
    expect(screen.queryByText(/记得微笑看着对方/)).toBeNull();

    const revealButtons = screen.getAllByRole('button', { name: '看答案' });
    expect(revealButtons).toHaveLength(2);
    fireEvent.click(revealButtons[0]);

    expect(screen.getByText('参考答案：谢谢你借我橡皮！')).toBeInTheDocument();
    expect(screen.getByText('小提示：记得微笑看着对方')).toBeInTheDocument();
    // The second prompt stays hidden until its own button is tapped.
    expect(screen.queryByText('参考答案：谢谢妈妈！')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    expect(screen.queryByText('参考答案：谢谢你借我橡皮！')).toBeNull();
    expect(screen.queryByText('小提示：记得微笑看着对方')).toBeNull();
  });
});
