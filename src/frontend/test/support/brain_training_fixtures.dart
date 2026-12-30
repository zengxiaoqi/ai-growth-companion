import 'dart:async';

import 'package:lingxi_companion/models/brain_training.dart';
import 'package:lingxi_companion/services/api_service.dart';

const brainApple = {'icon': '🍎', 'name': '苹果'};
const brainCat = {'icon': '🐱', 'name': '小猫'};

Map<String, dynamic> brainCatalogJson() => {
  'ageGroup': '5-6', 'questionsPerAttempt': 5,
  'themes': [
    {'id': 'pattern', 'name': '找规律'},
    {'id': 'count', 'name': '数一数'},
    {'id': 'compare', 'name': '比多少'},
    {'id': 'classify', 'name': '找不同类'},
    {'id': 'spatial', 'name': '空间方位'},
    {'id': 'reason', 'name': '小小推理家'},
  ],
  'difficulties': [
    {'id': 'beginner', 'name': '入门'},
    {'id': 'advanced', 'name': '进阶'},
  ],
};

List<Map<String, dynamic>> brainSceneJson() => [
  {'type': 'count', 'item': brainApple, 'count': 3},
  {'type': 'compare',
    'left': {'item': brainApple, 'count': 2},
    'right': {'item': brainCat, 'count': 4}},
  {'type': 'cards', 'items': [brainApple, brainCat]},
  {'type': 'relative_position', 'anchor': brainApple,
    'item': brainCat, 'position': 'topRight'},
  {'type': 'sequence', 'items': [brainApple, null, brainCat], 'target': brainCat},
];

Map<String, dynamic> brainAttemptJson() => {
  'attemptId': 'attempt-test', 'ageGroup': '5-6',
  'theme': 'pattern', 'difficulty': 'beginner', 'seed': 123, 'generatorVersion': 1,
  'questions': [
    for (var i = 0; i < 5; i++) {
      'questionIndex': i, 'prompt': '第${i + 1}道测试题',
      'speakText': '第${i + 1}道题的场景与选项朗读',
      'scene': brainSceneJson()[i],
      'options': [{'label': '选项甲'}, {'label': '选项乙'}, {'label': '选项丙'}],
      'correctIndex': 1, 'hint': '仔细看看图标。', 'skillTags': ['math'],
    },
  ],
};

Map<String, dynamic> brainResultJson() => {
  'attemptId': 'attempt-test', 'learningRecordId': 123,
  'score': 80, 'firstCorrectCount': 4, 'totalQuestions': 5,
  'wrongCount': 1, 'pointsAwarded': 3, 'completedAt': '2026-12-30T08:00:00Z',
};

class BrainFakeApi extends ApiService {
  int catalogCalls = 0;
  int createCalls = 0;
  int completeCalls = 0;
  int? createdChildId;
  String? createdTheme;
  String? createdDifficulty;
  String? completedId;
  Object? catalogError;
  Object? createError;
  Object? completeError;
  Completer<BrainAttempt>? pendingCreate;
  Completer<BrainResult>? pendingComplete;
  final List<BrainCompletion> submissions = [];

  @override
  Future<BrainCatalog> getBrainTrainingThemes() async {
    catalogCalls++;
    if (catalogError != null) throw catalogError!;
    return BrainCatalog.fromJson(brainCatalogJson());
  }

  @override
  Future<BrainAttempt> createBrainTrainingAttempt({required int childId,
      required String theme, required String difficulty}) async {
    createCalls++;
    createdChildId = childId;
    createdTheme = theme;
    createdDifficulty = difficulty;
    if (createError != null) throw createError!;
    if (pendingCreate != null) return pendingCreate!.future;
    return BrainAttempt.fromJson(brainAttemptJson());
  }

  @override
  Future<BrainResult> completeBrainTrainingAttempt(
      String attemptId, BrainCompletion completion) async {
    completeCalls++;
    completedId = attemptId;
    submissions.add(completion);
    if (completeError != null) throw completeError!;
    if (pendingComplete != null) return pendingComplete!.future;
    return BrainResult.fromJson(brainResultJson());
  }
}
