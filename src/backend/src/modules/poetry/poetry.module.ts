import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { PoetryService } from './poetry.service';
import { PoetryAnnotationService } from './poetry-annotation.service';
import { PoetryController } from './poetry.controller';
import { PoetryGameService } from './poetry-game.service';
import { PoetryGameController } from './poetry-game.controller';
import { Poem } from './entities/poem.entity';
import { Author } from './entities/author.entity';
import { Dynasty } from './entities/dynasty.entity';
import { PoemAnnotationRecord } from './entities/poem-annotation.entity';
import { DataSource } from 'typeorm';
import { initializePoetryDatabase } from './poetry-database';

@Module({
  imports: [
    // 已导入的诗词库只读使用；缺库时初始化最小内置数据。
    TypeOrmModule.forRootAsync({
      name: 'poetry',
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        type: 'sqlite',
        database: configService.get('POETRY_DB_PATH', 'poetry.db'),
        entities: [Poem, Author, Dynasty],
        synchronize: false, // 不对外部导入库执行 schema 同步
        logging: false,
      }),
      inject: [ConfigService],
      dataSourceFactory: async (options) => initializePoetryDatabase(new DataSource(options)),
    }),
    // 注册实体到 poetry 连接
    TypeOrmModule.forFeature([Poem, Author, Dynasty], 'poetry'),
    // 注解持久化表注册到默认（主库）连接
    TypeOrmModule.forFeature([PoemAnnotationRecord]),
  ],
  providers: [PoetryService, PoetryAnnotationService, PoetryGameService],
  controllers: [PoetryController, PoetryGameController],
  exports: [PoetryService, PoetryAnnotationService, PoetryGameService],
})
export class PoetryModule {}
