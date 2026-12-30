import { promises as fs } from 'fs';
import * as path from 'path';

const logPath = path.resolve(__dirname, '../../../storage', 'asset-misses.jsonl');

/** 所有素材用途共用原有 JSONL；观测写入失败不能变成素材解析失败。 */
export async function appendAssetMiss(event: {
  category: string;
  outcome: string;
  subject: string;
  role: string;
  kind: string;
  sourceLayer: string;
  topic?: string;
  reason?: string;
  failureReason?: string;
  nearest?: string;
  nearestAlias?: string;
  overlap?: number;
  rescued: boolean;
}): Promise<void> {
  try {
    const line = `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`;
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.appendFile(logPath, line, 'utf-8');
  } catch {
    // 磁盘只读、目录不可写等均不影响主流程。
  }
}
