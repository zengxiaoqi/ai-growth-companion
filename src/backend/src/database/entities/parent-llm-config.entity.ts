import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Parent-owned OpenAI-compatible LLM endpoint configuration.
 *
 * One row per parent (parentId unique). The API key is stored only as an
 * AES-256-GCM ciphertext (`apiKeyCipher`) and is never returned by any API.
 */
@Entity('parent_llm_config')
export class ParentLlmConfig {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ unique: true })
  parentId: number;

  @Column({ length: 512 })
  baseUrl: string;

  @Column({ length: 200 })
  model: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  casualModel: string | null;

  @Column({ type: 'text', nullable: true })
  apiKeyCipher: string | null;

  @Column({ default: true })
  enabled: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
