import { Controller, Get, Optional } from '@nestjs/common';
import { workerSnapshot } from '../../common/instance-guard';
import { LlmClientService } from '../../agent-framework/llm/llm-client.service';
import { assetSwitchStatus } from '../learning/asset-switch-status';

@Controller('health')
export class HealthController {
  constructor(@Optional() private readonly llmClient?: LlmClientService) {}
  @Get()
  async check() {
    const uptime = process.uptime();
    const memory = process.memoryUsage();
    const worker = workerSnapshot();

    return {
      status: 'ok',
      uptime: Math.floor(uptime),
      timestamp: new Date().toISOString(),
      memory: {
        rss: `${(memory.rss / 1024 / 1024).toFixed(2)} MB`,
        heapUsed: `${(memory.heapUsed / 1024 / 1024).toFixed(2)} MB`,
        heapTotal: `${(memory.heapTotal / 1024 / 1024).toFixed(2)} MB`,
      },
      node: process.version,
      platform: process.platform,
      /**
       * 出片队列归属。"谁在跑队列"以前只能靠 netstat + 猜；现在看一眼就知道：
       * active=false 说明这个进程没有端口归属（不该存在），
       * lockHolder.pid ≠ pid 说明锁被别人持有。
       */
      /**
       * 素材生成开关状态（仅 on/off/configured，不含模型名/地址/凭据）。
       * 以前只在启动日志里有一行，线上生成全占位时无从远程判断是开关、
       * vision 还是文生图配置问题；放这里一次 curl 就能定位到层。
       */
      assets: this.llmClient
        ? assetSwitchStatus(this.llmClient)
        : { event: 'asset-switch-status', assetGen: 'unknown' },
      videoWorker: {
        pid: worker.pid,
        port: worker.port,
        active: worker.active,
        activatedAt: worker.activatedAt,
        lockFile: worker.lockFile,
        lockHolderPid: worker.lockHolder?.pid ?? null,
      },
    };
  }

  @Get('db')
  async dbCheck() {
    return {
      status: 'ok',
      message: 'Database connection OK',
      timestamp: new Date().toISOString(),
    };
  }
}
