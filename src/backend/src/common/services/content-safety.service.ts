import { Injectable } from '@nestjs/common';
import {
  filterContent,
  isContentSafe,
  redactContent,
  type SafetyFilterResult,
} from '../../agent-framework/core/utils/content-safety';

/**
 * Content safety service that filters AI responses to ensure
 * child-appropriate, positive, and educational content.
 *
 * Delegates to the pure utilities in agent-framework/core so the word and
 * PII lists have a single owner; this class only adds NestJS DI.
 */
@Injectable()
export class ContentSafetyService {
  /**
   * Filter content through safety checks.
   * Returns sanitized content and a flag indicating if content was modified.
   * Appends an encouragement line when something was filtered — use
   * `redactContent` for structured payloads instead.
   */
  filterContent(content: string): SafetyFilterResult {
    if (!content || typeof content !== 'string') {
      return { content: content || '', wasFiltered: false };
    }
    return filterContent(content);
  }

  /**
   * Mask prohibited words and PII without the encouragement suffix.
   */
  redactContent(content: string): SafetyFilterResult {
    if (!content || typeof content !== 'string') {
      return { content: content || '', wasFiltered: false };
    }
    return redactContent(content);
  }

  /**
   * Check if content is safe (no prohibited content detected).
   */
  isContentSafe(content: string): boolean {
    if (!content || typeof content !== 'string') {
      return true;
    }
    return isContentSafe(content);
  }

  /**
   * Filter a structured story response.
   */
  filterStoryResponse(story: {
    title: string;
    content: string;
    questions: string[];
  }): typeof story {
    const titleResult = this.filterContent(story.title);
    const contentResult = this.filterContent(story.content);
    const filteredQuestions = story.questions.map((q) => this.filterContent(q).content);

    return {
      title: titleResult.content,
      content: contentResult.content,
      questions: filteredQuestions,
    };
  }
}
