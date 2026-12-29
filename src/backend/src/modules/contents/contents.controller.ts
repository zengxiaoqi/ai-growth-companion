import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  Req,
} from '@nestjs/common';
import { ContentsService } from './contents.service';
import { JwtAuthGuard, OptionalJwtAuthGuard } from '../../common/guards/jwt-auth.guard';

@Controller('contents')
export class ContentsController {
  constructor(private readonly contentsService: ContentsService) {}

  // 保持匿名可访问（探活 / 公共课程浏览）；携带 token 时追加家庭私有课程可见性。
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  async findAll(@Query() query: any, @Req() req?: any) {
    const viewer = req?.user;
    return viewer
      ? this.contentsService.findAll(query, viewer)
      : this.contentsService.findAll(query);
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  async findById(@Param('id') id: string, @Req() req?: any) {
    const viewer = req?.user;
    return viewer
      ? this.contentsService.findById(+id, viewer)
      : this.contentsService.findById(+id);
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  async create(@Body() data: any) {
    return this.contentsService.create(data);
  }
}
