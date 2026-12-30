import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useGameVoice } from '@/hooks/useGameVoice';
import api, { ApiError } from '@/services/api';
import type {
  BrainAnswer,
  BrainAttempt,
  BrainCompletion,
  BrainResult,
  BrainThemes,
} from '@/types/brain-training';
import BrainScene from './brain-training/BrainScene';

const button =
  'min-h-16 rounded-3xl px-6 py-4 text-lg font-bold transition-tactile active:scale-95 disabled:cursor-not-allowed disabled:opacity-50';
const primary = `${button} bg-primary text-on-primary shadow-tactile`;

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已过期，请重新登录后再来训练。';
    if (error.status === 403) return '暂时无法访问这个孩子的训练，请确认当前孩子账号。';
    if (error.status === 400)
      return '这次训练暂时无法进行，请确认使用的是 5–6 岁孩子账号。若年龄正确，请稍后重试。';
    if (error.status === 404) return '没有找到这次训练，请返回首页后重新开始。';
  }
  return '网络开小差了，请稍后重试。你的本轮答题会保留在当前页面。';
}

export default function BrainTrainingPage() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const navigate = useNavigate();
  let notice = '';
  if (!isAuthenticated || !user) notice = '请先登录孩子账号，再来开启脑力训练吧！';
  else if (user.type !== 'child') notice = '请先切换到孩子账号，再来开启脑力训练吧！';
  else if (user.age !== 5 && user.age !== 6)
    notice = '脑力训练目前适合 5–6 岁的小朋友，其他年龄的小朋友可以先探索首页课程哦！';

  if (isLoading)
    return (
      <p role="status" className="p-8 text-center">
        正在准备训练…
      </p>
    );
  if (notice)
    return (
      <main className="mx-auto max-w-xl space-y-6 p-6 text-center">
        <h1 className="text-3xl font-bold">脑力训练</h1>
        <p role="alert">{notice}</p>
        <button
          className={primary}
          onClick={() => navigate(isAuthenticated ? '/student' : '/login')}
        >
          {isAuthenticated ? '回首页' : '去登录'}
        </button>
      </main>
    );
  return <TrainingSession key={user!.id} childId={user!.id} onHome={() => navigate('/student')} />;
}

function TrainingSession({ childId, onHome }: { childId: number; onHome: () => void }) {
  const [catalog, setCatalog] = useState<BrainThemes | null>(null);
  const [loadVersion, setLoadVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState('');
  const [difficulty, setDifficulty] = useState('');
  const [attempt, setAttempt] = useState<BrainAttempt | null>(null);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<BrainAnswer[]>([]);
  const [solved, setSolved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BrainResult | null>(null);
  const lock = useRef(false);
  const startedAt = useRef(0);
  const submission = useRef<BrainCompletion | null>(null);
  const { speak, stop, isPlaying } = useGameVoice();

  useEffect(() => () => stop(), [stop]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api
      .getBrainTrainingThemes()
      .then((data) => {
        if (!active) return;
        setCatalog(data);
        setTheme(data.themes[0]?.id ?? '');
        setDifficulty(data.difficulties[0]?.id ?? '');
      })
      .catch((err: unknown) => {
        if (active) setError(errorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadVersion]);

  async function start() {
    if (lock.current || !theme || !difficulty) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const data = await api.createBrainTrainingAttempt({ childId, theme, difficulty });
      setAttempt(data);
      setAnswers([]);
      setIndex(0);
      setSolved(false);
      setResult(null);
      submission.current = null;
      startedAt.current = Date.now();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const question = attempt?.questions[index];
  const current = answers[index];
  const stars = answers.filter((answer) => answer.firstCorrect).length;

  function pick(selectedIndex: number) {
    if (!question || solved || lock.current) return;
    const correct = selectedIndex === question.correctIndex;
    const answer: BrainAnswer = current
      ? {
          ...current,
          retries: Math.min(100, current.retries + 1),
        }
      : { questionIndex: question.questionIndex, selectedIndex, firstCorrect: correct, retries: 0 };
    setAnswers([...answers.slice(0, index), answer]);
    setSolved(correct);
  }

  async function complete() {
    if (!attempt || !solved || answers.length !== attempt.questions.length || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    stop();
    submission.current ??= {
      answers,
      durationSec: Math.min(
        86400,
        Math.max(0, Math.floor((Date.now() - startedAt.current) / 1000)),
      ),
    };
    try {
      setResult(await api.completeBrainTrainingAttempt(attempt.attemptId, submission.current));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto min-h-app max-w-3xl space-y-6 px-4 pb-safe pb-12 pt-6 text-on-surface">
      <header className="flex items-center justify-between gap-4">
        <button
          className={`${button} bg-surface-container-high`}
          onClick={() => {
            stop();
            onHome();
          }}
          disabled={busy}
        >
          回首页
        </button>
        <h1 className="text-2xl font-black sm:text-3xl">脑力训练</h1>
      </header>
      {error && (
        <p
          role="alert"
          className="rounded-2xl bg-danger-container p-4 font-bold text-on-danger-container"
        >
          {error}
        </p>
      )}
      {result ? (
        <section className="panel-card-strong space-y-6 p-6 text-center">
          <div aria-hidden="true" className="text-6xl">
            🏆
          </div>
          <h2 className="text-3xl font-black">训练完成啦！</h2>
          <dl className="grid grid-cols-2 gap-4">
            {[
              ['得分', `${result.score} 分`],
              ['首答正确', `${result.firstCorrectCount} / ${result.totalQuestions} 题`],
              ['错题数', `${result.wrongCount} 题`],
              ['获得积分', `${result.pointsAwarded} 分`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-3xl bg-primary-container p-4">
                <dt>{label}</dt>
                <dd className="mt-2 text-2xl font-black">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-on-surface-variant">
            每天首次完成训练可以获得奖励积分，继续练习也很棒！
          </p>
          <button
            className={`${primary} w-full`}
            onClick={() => {
              setResult(null);
              setAttempt(null);
              setError('');
            }}
          >
            再来一局
          </button>
        </section>
      ) : attempt && question ? (
        <section className="panel-card-strong space-y-6 p-4 sm:p-6">
          <div className="flex items-center justify-between font-bold">
            <span>
              第 {index + 1} / {attempt.questions.length} 题
            </span>
            <span aria-label={`已获得 ${stars} 颗星星`}>⭐ {stars}</span>
          </div>
          <progress
            className="h-3 w-full accent-primary"
            aria-label="训练进度"
            value={index + (solved ? 1 : 0)}
            max={attempt.questions.length}
          />
          <h2 className="text-center text-2xl font-black">{question.prompt}</h2>
          <button
            className={`${button} w-full bg-secondary-container text-on-secondary-container`}
            onClick={() => (isPlaying ? stop() : speak(question.speakText))}
          >
            {isPlaying ? '停止朗读' : '听一听题目'}
          </button>
          <BrainScene scene={question.scene} />
          <div className="grid grid-cols-2 gap-3">
            {question.options.map((option, optionIndex) => (
              <button
                key={optionIndex}
                aria-label={`选项 ${option.label}`}
                disabled={
                  solved ||
                  busy ||
                  (!!current && current.retries >= 100 && optionIndex !== question.correctIndex)
                }
                onClick={() => pick(optionIndex)}
                className={`${button} border-2 border-outline-variant/30 bg-surface-container-lowest text-on-surface ${solved && optionIndex === question.correctIndex ? 'border-primary bg-primary-container' : ''}`}
              >
                {option.icon && (
                  <span aria-hidden="true" className="mb-2 block text-4xl">
                    {option.icon}
                  </span>
                )}
                {option.label}
              </button>
            ))}
          </div>
          {current && (
            <div
              role="status"
              className="rounded-3xl bg-primary-container p-4 text-center text-lg font-bold"
            >
              {solved
                ? current.firstCorrect
                  ? '⭐ 第一次就答对啦，送你一颗星！'
                  : '答对啦！认真思考真棒！'
                : `再试一试！${question.hint}`}
            </div>
          )}
          {solved &&
            (index < attempt.questions.length - 1 ? (
              <button
                className={`${primary} w-full`}
                onClick={() => {
                  stop();
                  setIndex(index + 1);
                  setSolved(false);
                }}
              >
                下一题
              </button>
            ) : (
              <button className={`${primary} w-full`} disabled={busy} onClick={complete}>
                {busy ? '正在保存成绩…' : error ? '重试保存成绩' : '完成训练'}
              </button>
            ))}
        </section>
      ) : (
        <section className="panel-card-strong space-y-6 p-6">
          <p className="text-center text-lg font-bold">
            每天动动脑，一起摘星星！适合 5–6 岁小朋友。
          </p>
          {loading ? (
            <p role="status">正在准备训练主题…</p>
          ) : catalog ? (
            <>
              <fieldset>
                <legend className="mb-3 text-xl font-black">选一个主题</legend>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {catalog.themes.map((item) => (
                    <button
                      key={item.id}
                      aria-pressed={theme === item.id}
                      disabled={busy}
                      className={`${button} ${theme === item.id ? 'bg-primary-container ring-2 ring-primary' : 'bg-surface-container-high'}`}
                      onClick={() => setTheme(item.id)}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend className="mb-3 text-xl font-black">选一个难度</legend>
                <div className="grid grid-cols-2 gap-3">
                  {catalog.difficulties.map((item) => (
                    <button
                      key={item.id}
                      aria-pressed={difficulty === item.id}
                      disabled={busy}
                      className={`${button} ${difficulty === item.id ? 'bg-secondary-container ring-2 ring-primary' : 'bg-surface-container-high'}`}
                      onClick={() => setDifficulty(item.id)}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              </fieldset>
              <p className="text-center">
                每轮 {catalog.questionsPerAttempt} 题，答错也可以再试哦。
              </p>
              <button
                className={`${primary} w-full`}
                disabled={busy || !theme || !difficulty}
                onClick={start}
              >
                {busy ? '正在准备题目…' : '开始训练'}
              </button>
            </>
          ) : (
            <button className={primary} onClick={() => setLoadVersion(loadVersion + 1)}>
              重新加载主题
            </button>
          )}
        </section>
      )}
    </main>
  );
}
