import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import {
  BrainQuestion,
  Difficulty,
  Theme,
} from '../../modules/brain-training/brain-training.generator';

export interface TrainingResult {
  attemptId: string;
  learningRecordId: number;
  score: number;
  firstCorrectCount: number;
  totalQuestions: number;
  wrongCount: number;
  pointsAwarded: number;
  completedAt: string;
}

@Entity('brain_training_attempts')
@Index('UQ_brain_training_daily_reward', ['childId', 'rewardDay'], { unique: true })
export class BrainTrainingAttempt {
  @PrimaryColumn({ type: 'varchar', length: 36 })
  id: string;

  @Column()
  childId: number;

  @Column({ type: 'varchar', length: 20 })
  theme: Theme;

  @Column({ type: 'varchar', length: 20 })
  difficulty: Difficulty;

  @Column({ type: 'varchar', length: 10 })
  seed: string;

  @Column({ default: 1 })
  generatorVersion: number;

  @Column({ type: 'simple-json' })
  questions: BrainQuestion[];

  @Column({ type: 'simple-json', nullable: true })
  result: TrainingResult | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  rewardDay: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
