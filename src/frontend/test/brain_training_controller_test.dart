import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingxi_companion/models/brain_training.dart';
import 'package:lingxi_companion/providers/brain_training_controller.dart';
import 'package:lingxi_companion/services/api_service.dart';

import 'support/brain_training_fixtures.dart';

void solveAll(BrainTrainingController training) {
  for (var i = 0; i < 5; i++) {
    training.pick(training.question!.correctIndex);
    training.next();
  }
}

void main() {
  late BrainFakeApi api;
  late BrainTrainingController training;

  setUp(() {
    api = BrainFakeApi();
    training = BrainTrainingController(api, childId: 27);
  });
  tearDown(() => training.dispose());

  test('创建使用所选主题难度和登录孩子，创建期间及训练中均防重复', () async {
    await training.loadCatalog();
    training.selectTheme('spatial');
    training.selectDifficulty('advanced');
    api.pendingCreate = Completer<BrainAttempt>();
    final pending = training.start();
    await training.start();
    expect(api.createCalls, 1);
    expect(api.createdChildId, 27);
    expect(api.createdTheme, 'spatial');
    expect(api.createdDifficulty, 'advanced');
    api.pendingCreate!.complete(BrainAttempt.fromJson(brainAttemptJson()));
    await pending;
    await training.start();
    expect(api.createCalls, 1);
  });

  test('保留首次错误选择，后续每次选择累加重试，答对后不可改答案', () async {
    await training.loadCatalog();
    await training.start();
    training.pick(-1);
    training.pick(99);
    expect(training.answers, isEmpty);
    training.pick(0);
    training.next();
    expect(training.index, 0);
    expect(training.currentAnswer!.retries, 0);
    training.pick(2);
    training.pick(1);
    training.pick(1);
    expect(training.solved, isTrue);
    expect(training.currentAnswer!.toJson(), {
      'questionIndex': 0, 'selectedIndex': 0, 'firstCorrect': false, 'retries': 2,
    });
    expect(training.stars, 0);
    training.next();
    training.pick(1);
    training.pick(0);
    expect(training.currentAnswer!.firstCorrect, isTrue);
    expect(training.currentAnswer!.retries, 0);
    expect(training.stars, 1);
  });

  test('重试次数受契约限制，达到上限仍能答对', () async {
    await training.loadCatalog();
    await training.start();
    for (var i = 0; i < 105; i++) {
      training.pick(0);
    }
    expect(training.currentAnswer!.retries, 100);
    expect(training.canPick(0), isFalse);
    training.pick(1);
    expect(training.solved, isTrue);
    expect(training.currentAnswer!.retries, 100);
    expect(training.currentAnswer!.selectedIndex, 0);
  });

  test('只在五题全部解决后提交，提交中和成功后不重复保存', () async {
    await training.loadCatalog();
    await training.start();
    await training.complete();
    expect(api.completeCalls, 0);
    solveAll(training);
    api.pendingComplete = Completer<BrainResult>();
    final pending = training.complete();
    await training.complete();
    expect(api.completeCalls, 1);
    expect(api.completedId, 'attempt-test');
    expect(api.submissions.single.answers.map((a) => a.questionIndex), [0, 1, 2, 3, 4]);
    api.pendingComplete!.complete(BrainResult.fromJson(brainResultJson()));
    await pending;
    await training.complete();
    expect(api.completeCalls, 1);
    expect(training.result!.score, 80);
    training.playAgain();
    expect(training.attempt, isNull);
    expect(training.answers, isEmpty);
    expect(training.catalog, isNotNull);
    api.pendingCreate = null;
    await training.start();
    expect(api.createCalls, 2);
    expect(training.result, isNull);
    expect(training.stars, 0);
  });

  test('保存失败保留进度，重试复用同一冻结载荷', () async {
    await training.loadCatalog();
    await training.start();
    training.pick(0);
    solveAll(training);
    api.completeError = Exception('offline');
    await training.complete();
    final first = api.submissions.single;
    expect(training.error, contains('本轮答题会保留'));
    expect(training.index, 4);
    expect(training.solved, isTrue);
    expect(training.result, isNull);
    api.completeError = null;
    await training.complete();
    expect(identical(first, api.submissions.last), isTrue);
    expect(first.answers.first.selectedIndex, 0);
    expect(first.answers.first.firstCorrect, isFalse);
    expect(first.answers.first.retries, 1);
    expect(first.durationSec, inInclusiveRange(0, 86400));
  });

  test('主题与创建失败均可重试', () async {
    api.catalogError = Exception('offline');
    await training.loadCatalog();
    expect(training.catalog, isNull);
    expect(training.busy, isFalse);
    api.catalogError = null;
    await training.loadCatalog();
    api.createError = Exception('offline');
    await training.start();
    expect(training.attempt, isNull);
    api.createError = null;
    await training.start();
    expect(training.question, isNotNull);
    expect(training.error, isNull);
  });

  test('页面释放后异步请求完成不再通知', () async {
    final local = BrainTrainingController(api, childId: 28);
    await local.loadCatalog();
    api.pendingCreate = Completer<BrainAttempt>();
    final pending = local.start();
    local.dispose();
    api.pendingCreate!.complete(BrainAttempt.fromJson(brainAttemptJson()));
    await expectLater(pending, completes);
  });

  test('拒绝不完整、重复题号、无效选项与未知场景快照', () {
    for (final mutate in <void Function(Map<String, dynamic>)>[
      (json) => (json['questions'] as List).removeLast(),
      (json) => json['questions'][4]['questionIndex'] = 0,
      (json) => json['questions'][0]['correctIndex'] = 100,
      (json) => json['questions'][0]['scene'] = {'type': 'html'},
      (json) => json['questions'][3]['scene']['position'] = 'unknown',
    ]) {
      final json = brainAttemptJson();
      mutate(json);
      expect(() => BrainAttempt.fromJson(json), throwsFormatException);
    }
  });

  test('API 路径、JWT 复用和结算字段严格符合契约', () async {
    final client = ApiService()..setToken('test-token');
    final requests = <RequestOptions>[];
    client.dio.interceptors.add(InterceptorsWrapper(onRequest: (request, handler) {
      requests.add(request);
      final data = request.path.endsWith('/themes') ? brainCatalogJson()
          : request.path.endsWith('/complete') ? brainResultJson() : brainAttemptJson();
      handler.resolve(Response(requestOptions: request, data: data, statusCode: 201));
    }));
    await client.getBrainTrainingThemes();
    await client.createBrainTrainingAttempt(childId: 27, theme: 'count', difficulty: 'advanced');
    final completion = BrainCompletion([
      const BrainAnswer(questionIndex: 0, selectedIndex: 2, firstCorrect: false, retries: 1),
    ], 12);
    await client.completeBrainTrainingAttempt('attempt-test', completion);
    expect(requests.map((r) => r.path), [
      '/brain-training/themes', '/brain-training/attempts',
      '/brain-training/attempts/attempt-test/complete',
    ]);
    expect(requests.map((r) => r.method), ['GET', 'POST', 'POST']);
    expect(requests.every((r) => r.headers['Authorization'] == 'Bearer test-token'), isTrue);
    expect(requests[1].data, {'childId': 27, 'theme': 'count', 'difficulty': 'advanced'});
    expect(requests[2].data, completion.toJson());
    client.dio.close();
  });

  test('HTTP 常见错误给出友好信息', () {
    for (final entry in {400: '5–6', 401: '登录', 403: '账号', 404: '重新开始'}.entries) {
      final request = RequestOptions(path: '/brain-training');
      final error = DioException(requestOptions: request,
          response: Response(requestOptions: request, statusCode: entry.key));
      expect(brainTrainingError(error), contains(entry.value));
    }
  });
}
