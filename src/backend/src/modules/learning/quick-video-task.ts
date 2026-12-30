import type { VideoGenerationStatus } from '../../database/entities/video-generation-task.entity';

/** Persist only generation inputs, never provider credentials or request objects. */
export interface QuickVideoContentRequest {
  topic: string;
  ageGroup: string;
  durationSec?: number;
  style?: string;
}

export type QuickVideoContentGenerator = (
  request: QuickVideoContentRequest,
) => Promise<Record<string, any>>;

/** Additive API contract; retain legacy status values for both existing clients. */
export function videoTaskState(status: VideoGenerationStatus) {
  return status === 'processing' ? 'running' : status === 'completed' ? 'succeeded' : status;
}
