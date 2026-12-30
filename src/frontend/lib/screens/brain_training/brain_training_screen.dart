import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../models/brain_training.dart';
import '../../providers/brain_training_controller.dart';
import '../../providers/user_provider.dart';
import '../../services/api_service.dart';
import '../../services/child_game_voice.dart';
import '../../theme/child_theme.dart';
import 'brain_scene.dart';

class BrainTrainingScreen extends StatelessWidget {
  const BrainTrainingScreen({super.key, this.speakHandler});
  final ChildSpeakHandler? speakHandler;

  static void _home(BuildContext context) =>
      Navigator.of(context).pushNamedAndRemoveUntil('/', (_) => false);

  @override
  Widget build(BuildContext context) {
    final user = context.watch<UserProvider>();
    final profile = user.currentUser;
    final age = int.tryParse('${profile?['age']}');
    final id = int.tryParse('${profile?['id']}');
    String? notice;
    if (!user.isLoggedIn) {
      notice = '请先登录孩子账号，再来开启脑力训练吧！';
    } else if (user.activeUserType != 'child' || profile?['type'] != 'child') {
      notice = '请先切换到孩子账号，再来开启脑力训练吧！';
    } else if (age != 5 && age != 6) {
      notice = '脑力训练目前适合 5–6 岁的小朋友，先去探索首页课程吧！';
    } else if (id == null || id <= 0) {
      notice = '孩子账号信息不完整，请重新登录后再来训练。';
    }
    if (user.isLoading || notice != null) {
      return Scaffold(
        appBar: AppBar(title: const Text('脑力训练')),
        body: Center(child: Padding(
          padding: const EdgeInsets.all(24),
          child: user.isLoading ? const CircularProgressIndicator() : Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(notice!, textAlign: TextAlign.center,
                  style: const TextStyle(fontSize: 20)),
              const SizedBox(height: 24),
              FilledButton(onPressed: () => _home(context),
                  child: Text(user.isLoggedIn ? '回首页' : '去登录')),
            ],
          ),
        )),
      );
    }
    return _TrainingSession(
      key: ValueKey(id), childId: id!, api: context.read<ApiService>(),
      speakHandler: speakHandler,
    );
  }
}

class _TrainingSession extends StatefulWidget {
  const _TrainingSession({super.key, required this.childId, required this.api,
    this.speakHandler});
  final int childId;
  final ApiService api;
  final ChildSpeakHandler? speakHandler;

  @override
  State<_TrainingSession> createState() => _TrainingSessionState();
}

class _TrainingSessionState extends State<_TrainingSession>
    with WidgetsBindingObserver {
  late final BrainTrainingController _training;
  late final ChildGameVoice _voice;
  late final Listenable _changes;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _training = BrainTrainingController(widget.api, childId: widget.childId);
    _voice = ChildGameVoice(speakHandler: widget.speakHandler);
    _changes = Listenable.merge([_training, _voice]);
    _training.loadCatalog();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) _voice.stop();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _training.dispose();
    _voice.dispose();
    super.dispose();
  }

  Widget _button(String label, VoidCallback? onPressed, {bool selected = false}) {
    final palette = ChildThemePalette.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 64, minWidth: double.infinity),
        child: FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: selected ? palette.cta : palette.soft,
            foregroundColor: selected ? palette.ctaInk : palette.ink,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
            textStyle: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
          ),
          onPressed: onPressed,
          child: Text(label, textAlign: TextAlign.center),
        ),
      ),
    );
  }

  Future<void> _start() async {
    await _training.start();
    if (mounted && _training.question != null) {
      _voice.speak(_training.question!.speakText);
    }
  }

  Widget _catalog() {
    final catalog = _training.catalog;
    if (catalog == null) {
      return _training.busy
          ? const Center(child: CircularProgressIndicator())
          : _button('重新加载主题', _training.loadCatalog);
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const Text('每天动动脑，一起摘星星！适合 5–6 岁小朋友。',
          textAlign: TextAlign.center, style: TextStyle(fontSize: 20)),
      const SizedBox(height: 20),
      const Text('选一个主题', style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
      for (final theme in catalog.themes)
        Semantics(selected: _training.theme == theme.id, child: _button(theme.name,
          _training.busy ? null : () => _training.selectTheme(theme.id),
          selected: _training.theme == theme.id)),
      const SizedBox(height: 16),
      const Text('选一个难度', style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
      for (final difficulty in catalog.difficulties)
        Semantics(selected: _training.difficulty == difficulty.id,
          child: _button(difficulty.name,
            _training.busy ? null : () => _training.selectDifficulty(difficulty.id),
            selected: _training.difficulty == difficulty.id)),
      Text('每轮 ${catalog.questionsPerAttempt} 题，答错也可以再试哦。',
          textAlign: TextAlign.center),
      _button(_training.busy ? '正在准备题目…' : '开始训练',
          _training.busy ? null : _start, selected: true),
    ]);
  }

  Widget _question(BrainQuestion question) {
    final current = _training.currentAnswer;
    final total = _training.attempt!.questions.length;
    final solved = _training.solved;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Text('第 ${_training.index + 1} / $total 题'),
        Text('⭐ ${_training.stars}', semanticsLabel: '已获得 ${_training.stars} 颗星星'),
      ]),
      const SizedBox(height: 12),
      LinearProgressIndicator(value: (_training.index + (solved ? 1 : 0)) / total,
          semanticsLabel: '训练进度'),
      const SizedBox(height: 20),
      Text(question.prompt, textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 26, fontWeight: FontWeight.bold)),
      _button(_voice.speaking ? '停止朗读' : '听一听题目', () {
        if (_voice.speaking) {
          _voice.stop();
        } else {
          _voice.speak(question.speakText);
        }
      }),
      const SizedBox(height: 12),
      BrainScene(scene: question.scene),
      const SizedBox(height: 16),
      for (var i = 0; i < question.options.length; i++)
        _button('${question.options[i].icon ?? ''} ${question.options[i].label}'.trim(),
          _training.canPick(i) ? () => _training.pick(i) : null,
          selected: solved && i == question.correctIndex),
      if (current != null)
        Semantics(liveRegion: true, child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 16),
          child: Text(solved
              ? (current.firstCorrect ? '⭐ 第一次就答对啦，送你一颗星！' : '答对啦！认真思考真棒！')
              : '再试一试！${question.hint}',
            textAlign: TextAlign.center, style: const TextStyle(fontSize: 20)),
        )),
      if (solved)
        _training.index < total - 1
          ? _button('下一题', () {
              _voice.stop();
              _training.next();
              _voice.speak(_training.question!.speakText);
            }, selected: true)
          : _button(_training.busy ? '正在保存成绩…'
              : _training.error != null ? '重试保存成绩' : '完成训练',
              _training.busy ? null : () {
                _voice.stop();
                _training.complete();
              }, selected: true),
    ]);
  }

  Widget _result(BrainResult result) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const Text('🏆', textAlign: TextAlign.center, style: TextStyle(fontSize: 64)),
      const Text('训练完成啦！', textAlign: TextAlign.center,
          style: TextStyle(fontSize: 28, fontWeight: FontWeight.bold)),
      const SizedBox(height: 24),
      for (final value in [
        '得分：${result.score} 分',
        '首答正确：${result.firstCorrectCount} / ${result.totalQuestions} 题',
        '错题数：${result.wrongCount} 题',
        '获得积分：${result.pointsAwarded} 分',
      ]) Padding(padding: const EdgeInsets.all(10),
          child: Text(value, textAlign: TextAlign.center, style: const TextStyle(fontSize: 22))),
      const Text('每天首次完成训练可以获得奖励积分，继续练习也很棒！', textAlign: TextAlign.center),
      _button('再来一局', _training.playAgain, selected: true),
      _button('回首页', () => BrainTrainingScreen._home(context)),
    ],
  );

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _changes,
    builder: (context, _) {
      final palette = ChildThemePalette.of(context);
      final result = _training.result;
      final question = _training.question;
      return Scaffold(
        backgroundColor: palette.paper,
        appBar: AppBar(title: const Text('脑力训练'), actions: [
          TextButton(onPressed: _training.busy ? null : () {
            _voice.stop();
            BrainTrainingScreen._home(context);
          }, child: const Text('回首页')),
        ]),
        body: SafeArea(child: SingleChildScrollView(
          // 阶段/题目切换时重建滚动位置，避免沿用选主题或上一题底部的位置。
          key: ValueKey(result != null ? 'result' : question != null
              ? '${_training.attempt!.attemptId}:${question.questionIndex}' : 'catalog'),
          padding: const EdgeInsets.all(16),
          child: Center(child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 640),
            child: Card(color: palette.card, child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                if (_training.error != null)
                  Semantics(liveRegion: true, child: Padding(
                    padding: const EdgeInsets.only(bottom: 20),
                    child: Text(_training.error!, style: TextStyle(
                        color: Theme.of(context).colorScheme.error, fontSize: 18)),
                  )),
                if (result != null) _result(result)
                else if (question != null) _question(question)
                else _catalog(),
              ]),
            )),
          )),
        )),
      );
    },
  );
}
