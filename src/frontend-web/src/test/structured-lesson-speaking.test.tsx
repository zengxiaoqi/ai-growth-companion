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
  });
});
