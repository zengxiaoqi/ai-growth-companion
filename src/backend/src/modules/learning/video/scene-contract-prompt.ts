/**
 * 分镜提示词里的"场景契约"片段：四个生成入口共用一份。
 *
 * 为什么要抽出来：分镜提示词在 `generate-video-content`、旧 `generate-video-data`、
 * `quick-video`、`generate-course-pack` 各有一份，字段描述一旦各写各的，新字段
 * 就会在某个入口悄悄缺失——模型不是不会写，是没人告诉它要写。
 *
 * 这里只写**声明方式**和组合规则，不写任何物品、场景、主题的词表。
 */

export const SCENE_CONTRACT_PROMPT = [
  '## Scene contract (MANDATORY: declare, do not leave it to the renderer to guess)',
  'Every scene declares what the picture must show. The backend only checks that the',
  'declaration is complete and that quoted numbers exist in the narration — it does not',
  'guess objects, places or times from Chinese text.',
  '',
  '- setting: { "timeOfDay": "day | dusk | night" } — required in v2. Use the time the',
  '  narration actually describes. A science topic that is abstract can still be "day".',
  '- props: 0-3 independent physical objects that must be visible in this scene.',
  '  * name: a concrete noun a child understands (<=12 chars), free-form; never a category',
  '    word or a pronoun. The same name means the same object across scenes.',
  '  * heightRatio: object height relative to a character (0.08-0.9; omit for 0.35).',
  '  * place: "hand" (held), "floor" (rests on the ground), "worn" (clothing),',
  '    "on" / "in" (on or inside another declared prop). "on"/"in" require anchor.',
  '  * anchor: the name of the supporting prop; holder is not used with an anchor.',
  '  * affords: geometry the supporting prop provides — "surface", "container",',
  '    "canopy", "page", or "@sky". Omit when the prop supports nothing.',
  '  * state: an object; omit it for a whole object. Write the detail inside the object:',
  '    { "kind": "split", "pieces": 2-8 } — one object cut apart;',
  '    { "kind": "open", "shows": "<prop name>" } — opened container showing that content;',
  '    { "kind": "empty" | "full", "contents": "<prop name>" }. Optional "from": the',
  '    narration sentence index at which the change happens.',
  '  * count: integer 1-10, only when the narration says a number of these objects.',
  '  * parts: integer 1-10, when the narration numbers parts of one object',
  '    (fingers, petals, star points — any object, not just hands).',
  '  * quote: REQUIRED whenever count/pieces/parts is written. It must be an exact',
  '    fragment of this scene narration that contains exactly that number.',
  '    Example: { "name": "小鸭", "count": 5, "quote": "五只小鸭" }.',
  '  * Combination rules: split excludes count (write more props instead); anchor wins',
  '    over holder; worn excludes anchor/state; nesting depth is one level',
  '    (A on B is fine, B on C is not); shows/contents each count toward the 3-prop budget.',
  '- animationTemplate.templateReason: when you choose a knowledge template (not',
  '  action.* / story-scene / whiteboard), copy an exact fragment (>=4 chars) of this',
  '  scene narration that mentions what the template actually draws. The template will',
  '  yield to another renderer if the fragment is not in the narration or names none of',
  '  the template content.',
  '- Number closure: every number in the narration must be covered by a declared quote',
  '  (numbers inside "第X", arithmetic expressions, and 3+ number sequences are exempt).',
  '  If you say two quantities, declare two counts (or a numbered track) with quotes.',
  '- action.track: when numbering cells/steps on a track, set cells (1-12 strings),',
  '  optional runner/path/highlight, and quote = the exact narration fragment listing them.',
  '- performance.actors[].count: when the narration counts copies of ONE character',
  '  ("三只小兔"), put count 2-4 on that actor plus quote = the exact fragment containing',
  '  that number. The scene verbs must all be ensemble-capable (walk/cheer/sit/wave/',
  '  clap/hips/speak). One actor with count — never extra actor entries — at most one',
  '  such actor per scene. If the number cannot be quoted, omit count and draw one.',
  '',
  'A declaration the renderer cannot honor is a failure, not a hint: do not declare',
  'state/place/count/parts you cannot support with narration text and props.',
].join('\n');

/** JSON schema fragment for `setting` and the extended `props` fields */
export const SCENE_CONTRACT_SCHEMA = [
  '"setting": { "timeOfDay": "day | dusk | night" },',
  '"props": "[{ name, heightRatio, place, holder, anchor, affords, count, quote, state: { kind, pieces | shows | contents, from }, parts }]",',
  '"performance.actors": "[{ id, label, role, count?, quote? }] — count/quote only for one counted character",',
  '"animationTemplate.templateReason": "string (exact narration fragment, >=4 chars)"',
].join('\n');