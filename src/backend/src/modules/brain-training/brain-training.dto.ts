import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { DIFFICULTIES, Difficulty, THEMES, Theme } from './brain-training.generator';

export class CreateAttemptDto {
  @IsInt()
  @Min(1)
  childId: number;

  @IsIn(Object.keys(THEMES))
  theme: Theme;

  @IsIn(DIFFICULTIES)
  difficulty: Difficulty;
}

export class TrainingAnswerDto {
  @IsInt()
  @Min(0)
  @Max(4)
  questionIndex: number;

  @IsBoolean()
  firstCorrect: boolean;

  @IsInt()
  @Min(0)
  @Max(100)
  retries: number;

  @IsInt()
  @Min(0)
  @Max(3)
  selectedIndex: number;
}

export class CompleteAttemptDto {
  @IsArray()
  @ArrayMinSize(5)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => TrainingAnswerDto)
  answers: TrainingAnswerDto[];

  @IsInt()
  @Min(0)
  @Max(86400)
  durationSec: number;
}
