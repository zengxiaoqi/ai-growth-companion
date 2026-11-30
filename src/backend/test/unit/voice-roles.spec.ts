import {
  normalizeVoiceRole,
  resolveVoiceForRole,
  VOICE_ROLES,
} from '../../src/modules/learning/video/voice-roles';

describe('voice roles', () => {
  afterEach(() => {
    delete process.env.VIDEO_VOICE_ROLE_MAP;
  });

  it('normalizes canonical roles case-insensitively', () => {
    expect(normalizeVoiceRole('child')).toBe('child');
    expect(normalizeVoiceRole(' TEACHER ')).toBe('teacher');
    expect(normalizeVoiceRole('Friend')).toBe('friend');
    for (const role of VOICE_ROLES) {
      expect(normalizeVoiceRole(role)).toBe(role);
    }
  });

  it('accepts the Chinese role names a model is likely to emit', () => {
    expect(normalizeVoiceRole('旁白')).toBe('narrator');
    expect(normalizeVoiceRole('小朋友')).toBe('child');
    expect(normalizeVoiceRole('老师')).toBe('teacher');
    expect(normalizeVoiceRole('伙伴')).toBe('friend');
  });

  it('rejects unknown, empty and non-string roles', () => {
    expect(normalizeVoiceRole('robot')).toBeUndefined();
    expect(normalizeVoiceRole('')).toBeUndefined();
    expect(normalizeVoiceRole('   ')).toBeUndefined();
    expect(normalizeVoiceRole(undefined)).toBeUndefined();
    expect(normalizeVoiceRole(42)).toBeUndefined();
  });

  it('leaves the voice untouched when no role is declared', () => {
    expect(resolveVoiceForRole(undefined)).toBeUndefined();
    expect(resolveVoiceForRole('robot')).toBeUndefined();
  });

  it('maps known roles to deterministic default voices', () => {
    expect(resolveVoiceForRole('narrator')).toBe('zh-CN-XiaoyiNeural');
    expect(resolveVoiceForRole('child')).toBe('zh-CN-YunxiaNeural');
    expect(resolveVoiceForRole('teacher')).toBe('zh-CN-XiaoxiaoNeural');
    expect(resolveVoiceForRole('friend')).toBe('zh-CN-YunxiNeural');
  });

  it('applies VIDEO_VOICE_ROLE_MAP overrides and ignores junk', () => {
    process.env.VIDEO_VOICE_ROLE_MAP = JSON.stringify({
      child: 'custom-child-voice',
      unknownRole: 'ignored',
      teacher: '',
    });

    expect(resolveVoiceForRole('child')).toBe('custom-child-voice');
    // Invalid entries do not erase the default mapping.
    expect(resolveVoiceForRole('teacher')).toBe('zh-CN-XiaoxiaoNeural');
  });

  it('ignores malformed override JSON', () => {
    process.env.VIDEO_VOICE_ROLE_MAP = '{not json';
    expect(resolveVoiceForRole('child')).toBe('zh-CN-YunxiaNeural');
  });
});
