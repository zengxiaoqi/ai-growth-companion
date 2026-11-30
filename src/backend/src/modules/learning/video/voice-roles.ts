/**
 * Narrator role → Edge TTS voice mapping.
 *
 * The renderer never speaks: narration audio is synthesized in the backend,
 * so multi-voice is a backend-only concern. Roles are declarative
 * (`scene.voiceRole`); unknown or missing roles fall back to the default
 * narrator voice, which keeps old storyboards byte-identical to before.
 *
 * Override per role with `VIDEO_VOICE_ROLE_MAP` (JSON), e.g.
 * `{"child":"zh-CN-YunxiaNeural","teacher":"zh-CN-XiaoxiaoNeural"}`.
 */

export type VoiceRole = 'narrator' | 'child' | 'teacher' | 'friend';

export const VOICE_ROLES: readonly VoiceRole[] = ['narrator', 'child', 'teacher', 'friend'];

const DEFAULT_ROLE_VOICES: Record<VoiceRole, string> = {
  narrator: 'zh-CN-XiaoyiNeural',
  child: 'zh-CN-YunxiaNeural',
  teacher: 'zh-CN-XiaoxiaoNeural',
  friend: 'zh-CN-YunxiNeural',
};

/** Tolerate the role names a model is likely to emit in Chinese. */
const ROLE_ALIASES: Record<string, VoiceRole> = {
  旁白: 'narrator',
  旁白音: 'narrator',
  孩子: 'child',
  小朋友: 'child',
  小主人公: 'child',
  主角: 'child',
  老师: 'teacher',
  教师: 'teacher',
  朋友: 'friend',
  伙伴: 'friend',
};

export function normalizeVoiceRole(value: unknown): VoiceRole | undefined {
  if (typeof value !== 'string') return undefined;
  const key = value.trim().toLowerCase();
  if (!key) return undefined;
  if ((VOICE_ROLES as readonly string[]).includes(key)) return key as VoiceRole;
  return ROLE_ALIASES[key];
}

function loadRoleOverrides(): Partial<Record<VoiceRole, string>> {
  const raw = process.env.VIDEO_VOICE_ROLE_MAP;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const overrides: Partial<Record<VoiceRole, string>> = {};
    for (const role of VOICE_ROLES) {
      const voice = (parsed as Record<string, unknown>)[role];
      if (typeof voice === 'string' && voice.trim()) {
        overrides[role] = voice.trim();
      }
    }
    return overrides;
  } catch {
    return {};
  }
}

/**
 * Resolve the TTS voice for a declared role. Returns undefined when the role
 * is absent or unknown so callers keep the service default (and its cache
 * key) untouched.
 */
export function resolveVoiceForRole(value: unknown): string | undefined {
  const role = normalizeVoiceRole(value);
  if (!role) return undefined;
  return loadRoleOverrides()[role] || DEFAULT_ROLE_VOICES[role];
}
