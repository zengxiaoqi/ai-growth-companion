import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { RewardModule } from '../reward/reward.module';
import { AbilitiesModule } from '../abilities/abilities.module';
import { LearningModule } from '../learning/learning.module';
import { BrainTrainingController } from './brain-training.controller';
import { BrainTrainingService } from './brain-training.service';

@Module({
  imports: [UsersModule, RewardModule, AbilitiesModule, LearningModule],
  controllers: [BrainTrainingController],
  providers: [BrainTrainingService],
})
export class BrainTrainingModule {}
