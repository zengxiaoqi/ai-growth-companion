import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ParentLlmConfig } from '../../database/entities/parent-llm-config.entity';
import { ParentLlmConfigController } from './parent-llm-config.controller';
import { ParentLlmConfigService } from './parent-llm-config.service';

@Module({
  imports: [TypeOrmModule.forFeature([ParentLlmConfig]), ConfigModule],
  providers: [ParentLlmConfigService],
  controllers: [ParentLlmConfigController],
  exports: [ParentLlmConfigService],
})
export class ParentLlmConfigModule {}
