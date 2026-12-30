import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import '../models/brain_training.dart';
import '../services/api_service.dart';

String brainTrainingError(Object error) {
  if (error is DioException) {
    switch (error.response?.statusCode) {
      case 401:
        return '登录已过期，请重新登录后再来训练。';
      case 403:
        return '暂时无法访问这个孩子的训练，请确认当前孩子账号。';
      case 400:
        return '暂时无法进行训练，请确认使用的是 5–6 岁孩子账号。年龄正确的话，请稍后重试。';
      case 404:
        return '没有找到这次训练，请回首页后重新开始。';
    }
  }
  if (error is FormatException || error is TypeError) {
    return '训练数据暂时无法读取，请稍后重试。';
  }
  return '网络开小差了，请重试。本轮答题会保留在当前页面。';
}

/// 每个孩子、每次页面访问独立持有，不与课程游戏的成绩回调混用。
class BrainTrainingController extends ChangeNotifier {
  BrainTrainingController(this._api, {required this.childId});

  final ApiService _api;
  final int childId;
  final Stopwatch _clock = Stopwatch();
  bool _disposed = false;
  bool _busy = false;
  BrainCatalog? _catalog;
  String? _theme;
  String? _difficulty;
  BrainAttempt? _attempt;
  BrainResult? _result;
  String? _error;
  int _index = 0;
  bool _solved = false;
  final List<BrainAnswer> _answers = [];
  BrainCompletion? _submission;

  bool get busy => _busy;
  BrainCatalog? get catalog => _catalog;
  String? get theme => _theme;
  String? get difficulty => _difficulty;
  BrainAttempt? get attempt => _attempt;
  BrainResult? get result => _result;
  String? get error => _error;
  int get index => _index;
  bool get solved => _solved;
  List<BrainAnswer> get answers => List.unmodifiable(_answers);
  BrainQuestion? get question => _attempt?.questions[_index];
  BrainAnswer? get currentAnswer =>
      _answers.length > _index ? _answers[_index] : null;
  int get stars => _answers.where((a) => a.firstCorrect).length;

  bool _begin() {
    if (_disposed || _busy) return false;
    _busy = true;
    _error = null;
    notifyListeners();
    return true;
  }

  void _end() {
    if (_disposed) return;
    _busy = false;
    notifyListeners();
  }

  Future<void> loadCatalog() async {
    if (_attempt != null || !_begin()) return;
    try {
      final data = await _api.getBrainTrainingThemes();
      if (_disposed) return;
      _catalog = data;
      _theme = data.themes.first.id;
      _difficulty = data.difficulties.first.id;
    } catch (error) {
      if (!_disposed) _error = brainTrainingError(error);
    } finally {
      _end();
    }
  }

  void selectTheme(String value) {
    if (_disposed || _busy || _attempt != null ||
        !(_catalog?.themes.any((c) => c.id == value) ?? false)) return;
    _theme = value;
    notifyListeners();
  }

  void selectDifficulty(String value) {
    if (_disposed || _busy || _attempt != null ||
        !(_catalog?.difficulties.any((c) => c.id == value) ?? false)) return;
    _difficulty = value;
    notifyListeners();
  }

  Future<void> start() async {
    if (_attempt != null || _theme == null || _difficulty == null || !_begin()) return;
    try {
      final data = await _api.createBrainTrainingAttempt(
          childId: childId, theme: _theme!, difficulty: _difficulty!);
      if (_disposed) return;
      _attempt = data;
      _answers.clear();
      _index = 0;
      _solved = false;
      _result = null;
      _submission = null;
      _clock..reset()..start();
    } catch (error) {
      if (!_disposed) _error = brainTrainingError(error);
    } finally {
      _end();
    }
  }

  bool canPick(int selectedIndex) {
    final q = question;
    return !_disposed && !_busy && !_solved && _result == null && q != null &&
        selectedIndex >= 0 && selectedIndex < q.options.length &&
        (currentAnswer == null || currentAnswer!.retries < 100 ||
            selectedIndex == q.correctIndex);
  }

  void pick(int selectedIndex) {
    if (!canPick(selectedIndex)) return;
    final q = question!;
    final correct = selectedIndex == q.correctIndex;
    final previous = currentAnswer;
    if (previous == null) {
      _answers.add(BrainAnswer(questionIndex: q.questionIndex,
          selectedIndex: selectedIndex, firstCorrect: correct));
    } else {
      // 到达契约上限后仍允许答对，但不再增加重试次数。
      _answers[_index] = previous.retries < 100 ? previous.retry() : previous;
    }
    _solved = correct;
    notifyListeners();
  }

  void next() {
    if (_disposed || _busy || !_solved || _attempt == null ||
        _index >= _attempt!.questions.length - 1) return;
    _index++;
    _solved = false;
    notifyListeners();
  }

  Future<void> complete() async {
    if (_attempt == null || _result != null || !_solved ||
        _answers.length != _attempt!.questions.length || !_begin()) return;
    // 首次提交即冻结用时和答案；失败重试不改变载荷。
    _submission ??= BrainCompletion(_answers,
        _clock.elapsed.inSeconds.clamp(0, 86400).toInt());
    try {
      final data = await _api.completeBrainTrainingAttempt(
          _attempt!.attemptId, _submission!);
      if (_disposed) return;
      _result = data;
      _clock.stop();
    } catch (error) {
      if (!_disposed) _error = brainTrainingError(error);
    } finally {
      _end();
    }
  }

  void playAgain() {
    if (_disposed || _busy || _result == null) return;
    _attempt = null;
    _result = null;
    _submission = null;
    _answers.clear();
    _index = 0;
    _solved = false;
    _error = null;
    _clock.reset();
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _clock.stop();
    super.dispose();
  }
}
