import {
  Controller,
  createParamDecorator,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { BrainTrainingService, TrainingViewer } from './brain-training.service';
import { CompleteAttemptDto, CreateAttemptDto } from './brain-training.dto';

// The app's global pipe strips unknown fields before ordinary @Body pipes run.
// Custom parameters bypass that pipe's default validation; validate the raw body
// here instead so strict rejection behaves identically in tests and production.
const TrainingBody = createParamDecorator(
  (_data, context) => context.switchToHttp().getRequest().body,
);

@Controller('brain-training')
@UseGuards(JwtAuthGuard)
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    validateCustomDecorators: true,
  }),
)
export class BrainTrainingController {
  constructor(private readonly service: BrainTrainingService) {}

  @Get('themes')
  themes() {
    return this.service.themes();
  }

  @Post('attempts')
  @ApiBody({ type: CreateAttemptDto })
  create(@Req() req: { user: TrainingViewer }, @TrainingBody() dto: CreateAttemptDto) {
    return this.service.create(req.user, dto);
  }

  @Post('attempts/:id/complete')
  @ApiBody({ type: CompleteAttemptDto })
  complete(
    @Req() req: { user: TrainingViewer },
    @Param('id', new ParseUUIDPipe()) id: string,
    @TrainingBody() dto: CompleteAttemptDto,
  ) {
    return this.service.complete(req.user, id, dto);
  }
}
