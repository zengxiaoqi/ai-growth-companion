/**
 * 一幕的表情通道。
 *
 * 旁白已经把情绪说给孩子听了（"耳朵耷拉下来""开心地笑了"），画面却永远一张
 * 笑脸，是图文不符。只认旁白的显式情绪词。
 *
 * 但一幕里常常两种情绪都有："小熊很难过……两个人一起吃，真甜呀！" 整幕按
 * "悲伤优先"渲染，QA 就会在最后那句判"画面情绪与旁白不符"（任务 92 的
 * blocker）。所以这里不只给一个表情，还给反转点：反转点之前用前者，之后用
 * 后者。渲染层按帧切换，表情跟得上旁白。
 */

export type SceneMood = 'sad' | 'happy';

export type SceneMoodArc = {
  /** 开场表情。没有显式情绪词时为空（渲染层画默认表情） */
  mood?: SceneMood;
  /** 情绪反转点：0..1 的场景进度，此点之后表情变为 happy。只有 sad→happy 才给 */
  moodFrom?: number;
};

/**
 * 情绪词只登记**词根**的极性；否定与减量由相邻上下文合成，不各抄一份清单。
 * "不开心""没高兴起来"在结构上就是"否定 + 正面词"，算负面证据；
 * 把每个反义外壳再写进 SAD 表，等于让词表追着语料跑。
 */
const SAD = /耷拉|低着头|难过|伤心|委屈|哭|害怕|紧张|孤单|孤零零|寂寞|闷闷不乐|垂头丧气|唉声叹气/;
const HAPPY = /开心|高兴|笑|欢呼|拍手|鼓掌|兴奋|快乐/g;
/**
 * "快乐也变少了""笑不出来了"不是开心证据：情绪词后面紧跟减量/消失时，
 * 这句在说"没那么多快乐"。只对同一分句生效，跨过标点就不再算修饰。
 */
const NEGATED_AFTER = /^[^。！？；]{0,5}(变少|减少|少|不多|没了|不见了|不如)/;
/**
 * "不开心""没高兴起来"里的"开心"是情绪词的反义外壳。只看紧邻的三个字
 * 窗口内是否是否定词（允许"不太/有点不"）。
 */
const NEGATOR_BEFORE = /(不|没|别|未)[^。！？；]{0,2}$/;

type HappyMatch = RegExpExecArray;

function isNegatedHappy(narration: string, match: HappyMatch): boolean {
  const end = match.index + match[0].length;
  const rest = narration.slice(end, end + 8);
  if (NEGATED_AFTER.test(rest)) return true;
  const before = narration.slice(Math.max(0, match.index - 3), match.index);
  return NEGATOR_BEFORE.test(before);
}

function eachHappy(narration: string): HappyMatch[] {
  HAPPY.lastIndex = 0;
  const out: HappyMatch[] = [];
  let match: RegExpExecArray | null;
  while ((match = HAPPY.exec(narration))) out.push(match);
  return out;
}

/** 第一处**没被否定**的开心证据；被否定的出现继续往后找 */
function firstHappyIndex(narration: string): number {
  for (const match of eachHappy(narration)) {
    if (!isNegatedHappy(narration, match)) return match.index;
  }
  return -1;
}

/** 第一处负面证据：难过的词根，或被否定的正面词（否定词的位置更贴近语义起点） */
function firstSadIndex(narration: string): number {
  let at = narration.search(SAD);
  for (const match of eachHappy(narration)) {
    if (!isNegatedHappy(narration, match)) continue;
    const negationStart = Math.max(0, match.index - 1);
    at = at < 0 ? negationStart : Math.min(at, negationStart);
  }
  return at;
}

/**
 * silentNarration 由调用方判定（同一份"沉默"语义还决定要不要出气泡），
 * 这里只消费结论，不重复维护正则。
 */
export function resolveSceneMood(narration: string, silentNarration: boolean): SceneMoodArc {
  if (silentNarration) return { mood: 'sad' };

  const sadAt = firstSadIndex(narration);
  const happyAt = firstHappyIndex(narration);

  // 难过在前、开心在后：整幕先从难过切到开心，反转点按字符位置折算成进度。
  // 情绪句都在后面时也不会整幕板着脸到最后——切点跟从句首开始。
  if (sadAt >= 0 && happyAt > sadAt && narration.length > 0) {
    return { mood: 'sad', moodFrom: happyAt / narration.length };
  }
  // 开心在前、难过在后（"笑着笑着哭了"）：以收尾的难过为准，不做双反转。
  if (sadAt >= 0) return { mood: 'sad' };
  if (happyAt >= 0) return { mood: 'happy' };
  return {};
}
