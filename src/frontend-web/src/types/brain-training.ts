export interface BrainIcon {
  icon: string;
  name: string;
}

export type BrainPosition =
  'top' | 'bottom' | 'left' | 'right' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';

export type BrainScene =
  | { type: 'count'; item: BrainIcon; count: number }
  | {
      type: 'compare';
      left: { item: BrainIcon; count: number };
      right: { item: BrainIcon; count: number };
    }
  | { type: 'cards'; items: BrainIcon[] }
  | { type: 'relative_position'; anchor: BrainIcon; item: BrainIcon; position: BrainPosition }
  | { type: 'sequence'; items: (BrainIcon | null)[]; target?: BrainIcon };

export interface BrainQuestion {
  questionIndex: number;
  prompt: string;
  speakText: string;
  scene: BrainScene;
  options: { label: string; icon?: string }[];
  correctIndex: number;
  hint: string;
  skillTags: string[];
}

export interface BrainThemes {
  ageGroup: string;
  questionsPerAttempt: number;
  themes: { id: string; name: string }[];
  difficulties: { id: string; name: string }[];
}

export interface BrainAttempt {
  attemptId: string;
  ageGroup: string;
  theme: string;
  difficulty: string;
  seed: number;
  generatorVersion: number;
  questions: BrainQuestion[];
}

export interface BrainAnswer {
  questionIndex: number;
  selectedIndex: number;
  firstCorrect: boolean;
  retries: number;
}

export interface BrainCompletion {
  answers: BrainAnswer[];
  durationSec: number;
}

export interface BrainResult {
  attemptId: string;
  learningRecordId: number;
  score: number;
  firstCorrectCount: number;
  totalQuestions: number;
  wrongCount: number;
  pointsAwarded: number;
  completedAt: string;
}
