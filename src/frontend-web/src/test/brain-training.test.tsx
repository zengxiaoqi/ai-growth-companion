import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import BrainTrainingPage from '@/components/BrainTrainingPage';
import BrainScene from '@/components/brain-training/BrainScene';
import api, { ApiError } from '@/services/api';
import type { BrainAttempt, BrainPosition, BrainScene as Scene } from '@/types/brain-training';

const auth = vi.hoisted(() => ({
  user: { id: 7, type: 'child', age: 5 } as { id: number; type: string; age: number } | null,
  isAuthenticated: true,
  isLoading: false,
}));
const voice = vi.hoisted(() => ({ speak: vi.fn(), stop: vi.fn(), isPlaying: false }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useGameVoice', () => ({ useGameVoice: () => voice }));
vi.mock('@/services/api', async (original) => {
  const actual = await original<typeof import('@/services/api')>();
  return {
    ...actual,
    default: {
      getBrainTrainingThemes: vi.fn(),
      createBrainTrainingAttempt: vi.fn(),
      completeBrainTrainingAttempt: vi.fn(),
    },
  };
});

const apple = { icon: '🍎', name: '苹果' };
const rabbit = { icon: '🐰', name: '小兔' };
const scenes: Scene[] = [
  { type: 'count', item: apple, count: 3 },
  { type: 'compare', left: { item: apple, count: 2 }, right: { item: rabbit, count: 4 } },
  { type: 'cards', items: [apple, rabbit] },
  { type: 'relative_position', item: rabbit, anchor: apple, position: 'topRight' },
  { type: 'sequence', items: [apple, null, rabbit], target: rabbit },
];
const attempt: BrainAttempt = {
  attemptId: 'test-attempt',
  ageGroup: '5-6',
  theme: 'count',
  difficulty: 'beginner',
  seed: 1,
  generatorVersion: 1,
  questions: scenes.map((scene, questionIndex) => ({
    questionIndex,
    scene,
    prompt: `题目${questionIndex + 1}`,
    speakText: `完整朗读${questionIndex + 1}`,
    hint: '看看图中的物品',
    options: [{ label: '正确' }, { label: '再想想' }],
    correctIndex: 0,
    skillTags: ['math'],
  })),
};

function renderPage() {
  return render(
    <MemoryRouter>
      <BrainTrainingPage />
    </MemoryRouter>,
  );
}
async function begin(user: ReturnType<typeof userEvent.setup>) {
  renderPage();
  await user.click(await screen.findByRole('button', { name: '开始训练' }));
  await screen.findByText('题目1');
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.user = { id: 7, type: 'child', age: 5 };
  auth.isAuthenticated = true;
  vi.mocked(api.getBrainTrainingThemes)
    .mockReset()
    .mockResolvedValue({
      ageGroup: '5-6',
      questionsPerAttempt: 5,
      themes: ['找规律', '数一数', '比多少', '找不同类', '空间方位', '小小推理家'].map(
        (name, i) => ({ id: `theme-${i}`, name }),
      ),
      difficulties: [
        { id: 'beginner', name: '入门' },
        { id: 'advanced', name: '进阶' },
      ],
    });
  vi.mocked(api.createBrainTrainingAttempt).mockReset().mockResolvedValue(attempt);
  vi.mocked(api.completeBrainTrainingAttempt).mockReset();
});

describe('脑力训练流程', () => {
  it('使用登录孩子和服务端主题、难度创建训练', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: '数一数' }));
    await user.click(screen.getByRole('button', { name: '进阶' }));
    await user.click(screen.getByRole('button', { name: '开始训练' }));
    expect(api.createBrainTrainingAttempt).toHaveBeenCalledWith({
      childId: 7,
      theme: 'theme-1',
      difficulty: 'advanced',
    });
    await user.click(await screen.findByRole('button', { name: '听一听题目' }));
    expect(voice.speak).toHaveBeenCalledWith('完整朗读1');
  });

  it('保留首次选择和重试次数，同一尝试失败重试且提交中防重复', async () => {
    const user = userEvent.setup();
    await begin(user);
    await user.click(screen.getByRole('button', { name: '选项 再想想' }));
    expect(screen.getByRole('status')).toHaveTextContent('看看图中的物品');
    await user.click(screen.getByRole('button', { name: '选项 再想想' }));
    await user.click(screen.getByRole('button', { name: '选项 正确' }));
    expect(screen.getByLabelText('已获得 0 颗星星')).toBeInTheDocument();
    for (let i = 1; i < 5; i++) {
      await user.click(screen.getByRole('button', { name: '下一题' }));
      await user.click(screen.getByRole('button', { name: '选项 正确' }));
      expect(screen.getByRole('status')).toHaveTextContent('第一次就答对啦');
      expect(screen.getByRole('button', { name: '选项 正确' })).toBeDisabled();
    }
    vi.mocked(api.completeBrainTrainingAttempt).mockRejectedValueOnce(new Error('offline'));
    await user.click(screen.getByRole('button', { name: '完成训练' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络开小差');
    const [id, body] = vi.mocked(api.completeBrainTrainingAttempt).mock.calls[0];
    expect(id).toBe('test-attempt');
    expect(body.answers).toEqual(
      attempt.questions.map((q, i) => ({
        questionIndex: q.questionIndex,
        selectedIndex: i === 0 ? 1 : 0,
        firstCorrect: i !== 0,
        retries: i === 0 ? 2 : 0,
      })),
    );
    expect(Number.isInteger(body.durationSec)).toBe(true);
    let resolve!: (value: Awaited<ReturnType<typeof api.completeBrainTrainingAttempt>>) => void;
    vi.mocked(api.completeBrainTrainingAttempt).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await user.dblClick(screen.getByRole('button', { name: '重试保存成绩' }));
    expect(screen.getByRole('button', { name: '正在保存成绩…' })).toBeDisabled();
    expect(api.completeBrainTrainingAttempt).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.completeBrainTrainingAttempt).mock.calls[1]).toEqual([id, body]);
    await act(async () =>
      resolve({
        attemptId: id,
        score: 80,
        firstCorrectCount: 4,
        wrongCount: 1,
        pointsAwarded: 0,
        totalQuestions: 5,
        learningRecordId: 1,
        completedAt: '',
      }),
    );
    expect(await screen.findByText('训练完成啦！')).toBeInTheDocument();
    expect(screen.getByText('80 分')).toBeInTheDocument();
    expect(screen.getByText('4 / 5 题')).toBeInTheDocument();
    expect(screen.getByText('1 题')).toBeInTheDocument();
    expect(screen.getByText('0 分')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '再来一局' }));
    expect(screen.getByRole('button', { name: '开始训练' })).toBeInTheDocument();
  });

  it.each([
    [null, false, '请先登录孩子账号'],
    [{ id: 7, type: 'parent', age: 30 }, true, '请先切换到孩子账号'],
    [{ id: 7, type: 'child', age: 4 }, true, '目前适合 5–6 岁'],
    [{ id: 7, type: 'child', age: 7 }, true, '目前适合 5–6 岁'],
  ])('对不符合条件的身份友好提示 %j', (user, loggedIn, message) => {
    auth.user = user;
    auth.isAuthenticated = loggedIn;
    renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(api.getBrainTrainingThemes).not.toHaveBeenCalled();
  });

  it('主题加载失败可重试，服务端年龄校验失败显示友好提示', async () => {
    const user = userEvent.setup();
    vi.mocked(api.getBrainTrainingThemes).mockRejectedValueOnce(new Error('offline'));
    renderPage();
    await user.click(await screen.findByRole('button', { name: '重新加载主题' }));
    vi.mocked(api.createBrainTrainingAttempt).mockRejectedValueOnce(
      new ApiError('invalid child', 400),
    );
    await user.click(await screen.findByRole('button', { name: '开始训练' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('5–6 岁孩子账号');
    expect(screen.getByRole('button', { name: '开始训练' })).toBeEnabled();
  });
});

describe('脑力训练场景', () => {
  it('按真实数量显示 count 和 compare 两栏', () => {
    const { rerender } = render(<BrainScene scene={scenes[0]} />);
    expect(screen.getAllByText('苹果')).toHaveLength(3);
    rerender(<BrainScene scene={scenes[1]} />);
    expect(within(screen.getByLabelText('左边')).getAllByText('苹果')).toHaveLength(2);
    expect(within(screen.getByLabelText('右边')).getAllByText('小兔')).toHaveLength(4);
  });
  it('显示图卡、序列空位和目标物', () => {
    const { rerender } = render(<BrainScene scene={scenes[2]} />);
    expect(screen.getByText('苹果')).toBeInTheDocument();
    expect(screen.getByText('小兔')).toBeInTheDocument();
    rerender(<BrainScene scene={scenes[4]} />);
    expect(screen.getByLabelText('待补空位')).toHaveTextContent('?');
    expect(screen.getByText('找一找')).toBeInTheDocument();
  });
  it.each(
    Object.entries({
      topLeft: 0,
      top: 1,
      topRight: 2,
      left: 3,
      right: 5,
      bottomLeft: 6,
      bottom: 7,
      bottomRight: 8,
    }),
  )('以屏幕为准显示方位 %s', (position, cell) => {
    render(
      <BrainScene
        scene={{
          type: 'relative_position',
          anchor: apple,
          item: rabbit,
          position: position as BrainPosition,
        }}
      />,
    );
    expect(screen.getByText('小兔').closest('[data-position-cell]')).toHaveAttribute(
      'data-position-cell',
      String(cell),
    );
    expect(screen.getByText('苹果').closest('[data-position-cell]')).toHaveAttribute(
      'data-position-cell',
      '4',
    );
  });
});
