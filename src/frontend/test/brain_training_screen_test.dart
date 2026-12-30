import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:lingxi_companion/models/brain_training.dart';
import 'package:lingxi_companion/providers/content_provider.dart';
import 'package:lingxi_companion/providers/learning_provider.dart';
import 'package:lingxi_companion/providers/user_provider.dart';
import 'package:lingxi_companion/screens/brain_training/brain_scene.dart';
import 'package:lingxi_companion/screens/brain_training/brain_training_screen.dart';
import 'package:lingxi_companion/screens/child/child_home_screen.dart';
import 'package:lingxi_companion/services/api_service.dart';
import 'package:lingxi_companion/services/storage_service.dart';
import 'package:lingxi_companion/theme/child_theme.dart';

import 'support/brain_training_fixtures.dart';

class _User extends UserProvider {
  // ignore: use_super_parameters
  _User(StorageService storage) : super(storage);
  Map<String, dynamic>? profile = {'id': 27, 'type': 'child', 'age': 5};

  @override
  Map<String, dynamic>? get currentUser => profile;
  @override
  bool get isLoggedIn => profile != null;
  @override
  bool get isLoading => false;
  @override
  String get activeUserType => profile?['type'] as String? ?? 'child';

  void change(Map<String, dynamic>? value) {
    profile = value;
    notifyListeners();
  }
}

class _Content extends ContentProvider {
  // ignore: use_super_parameters
  _Content(ApiService api) : super(api);
  @override
  List<Map<String, dynamic>> get contents => [{'id': 1, 'title': '测试课程'}];
}

Future<void> tapText(WidgetTester tester, String label) async {
  final target = find.text(label).last;
  await tester.ensureVisible(target);
  await tester.pumpAndSettle();
  await tester.tap(target);
  await tester.pumpAndSettle();
}

void main() {
  late BrainFakeApi api;
  late StorageService storage;
  late _User user;
  late List<String> spoken;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    storage = StorageService(await SharedPreferences.getInstance());
    user = _User(storage);
    api = BrainFakeApi();
    spoken = [];
  });

  Future<void> mount(WidgetTester tester, {bool home = false,
      ChildThemeKey theme = ChildThemeKey.honey}) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(MultiProvider(
      providers: [
        Provider<ApiService>.value(value: api),
        ChangeNotifierProvider<UserProvider>.value(value: user),
        ChangeNotifierProvider(create: (_) => LearningProvider(storage)),
        ChangeNotifierProvider<ContentProvider>(create: (_) => _Content(api)),
      ],
      child: MaterialApp(
        theme: buildChildTheme(theme),
        home: home ? const Scaffold(body: ChildHomeContent())
            : const Scaffold(body: Text('首页占位')),
        initialRoute: home ? '/' : '/brain-training',
        routes: {'/brain-training': (_) => BrainTrainingScreen(
          speakHandler: (text) async { spoken.add(text); },
        )},
      ),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
  }

  testWidgets('首页沿用现有入口样式并导航到脑力训练', (tester) async {
    await mount(tester, home: true);
    await tapText(tester, '脑力训练');
    expect(find.byType(BrainTrainingScreen), findsOneWidget);
    expect(api.catalogCalls, 1);
    expect(find.text('选一个主题'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('六主题两档难度、五题重试朗读及结果再来一局', (tester) async {
    await mount(tester);
    for (final choice in brainCatalogJson()['themes'] as List) {
      expect(find.text(choice['name'] as String), findsOneWidget);
    }
    expect(find.text('入门'), findsOneWidget);
    expect(find.text('进阶'), findsOneWidget);
    await tapText(tester, '空间方位');
    await tapText(tester, '进阶');
    await tapText(tester, '开始训练');
    expect(api.createdChildId, 27);
    expect(tester.getTopLeft(find.text('第1道测试题')).dy, inInclusiveRange(0, 844));
    expect(api.createdTheme, 'spatial');
    expect(api.createdDifficulty, 'advanced');
    expect(spoken, contains('第1道题的场景与选项朗读'));
    await tapText(tester, '听一听题目');
    expect(spoken.where((t) => t == '第1道题的场景与选项朗读').length, 2);
    await tapText(tester, '选项甲');
    expect(find.text('再试一试！仔细看看图标。'), findsOneWidget);
    expect(find.text('下一题'), findsNothing);
    await tapText(tester, '选项乙');
    expect(find.text('答对啦！认真思考真棒！'), findsOneWidget);
    expect(find.text('⭐ 0'), findsOneWidget);
    for (var index = 1; index < 5; index++) {
      await tapText(tester, '下一题');
      expect(find.text('第 ${index + 1} / 5 题'), findsOneWidget);
      expect(tester.getTopLeft(find.text('第${index + 1}道测试题')).dy,
          inInclusiveRange(0, 844));
      await tapText(tester, '选项乙');
    }
    expect(find.text('⭐ 4'), findsOneWidget);
    await tapText(tester, '完成训练');
    expect(find.text('训练完成啦！'), findsOneWidget);
    expect(find.text('得分：80 分'), findsOneWidget);
    expect(find.text('首答正确：4 / 5 题'), findsOneWidget);
    expect(find.text('错题数：1 题'), findsOneWidget);
    expect(find.text('获得积分：3 分'), findsOneWidget);
    expect(api.completeCalls, 1);
    expect(api.submissions.single.answers.first.toJson(), {
      'questionIndex': 0, 'selectedIndex': 0, 'firstCorrect': false, 'retries': 1,
    });
    await tapText(tester, '再来一局');
    expect(find.text('选一个主题'), findsOneWidget);
    await tapText(tester, '开始训练');
    expect(api.createCalls, 2);
    expect(find.text('⭐ 0'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('保存失败显示重试入口并保留最后一题', (tester) async {
    await mount(tester);
    await tapText(tester, '开始训练');
    for (var index = 0; index < 5; index++) {
      await tapText(tester, '选项乙');
      if (index < 4) await tapText(tester, '下一题');
    }
    api.completeError = Exception('offline');
    await tapText(tester, '完成训练');
    expect(find.text('第 5 / 5 题'), findsOneWidget);
    expect(find.text('重试保存成绩'), findsOneWidget);
    api.completeError = null;
    await tapText(tester, '重试保存成绩');
    expect(find.text('训练完成啦！'), findsOneWidget);
    expect(identical(api.submissions.first, api.submissions.last), isTrue);
    await tapText(tester, '回首页');
    expect(find.text('首页占位'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('未登录、年龄不符和家长账号友好提示且不发请求', (tester) async {
    user.profile = null;
    await mount(tester);
    expect(find.text('请先登录孩子账号，再来开启脑力训练吧！'), findsOneWidget);
    expect(find.text('去登录'), findsOneWidget);
    user.change({'id': 27, 'type': 'child', 'age': 4});
    await tester.pump();
    expect(find.textContaining('目前适合 5–6'), findsOneWidget);
    user.change({'id': 1, 'type': 'parent', 'age': 30});
    await tester.pump();
    expect(find.text('请先切换到孩子账号，再来开启脑力训练吧！'), findsOneWidget);
    expect(api.catalogCalls, 0);
    expect(api.createCalls, 0);
    expect(tester.takeException(), isNull);
  });

  testWidgets('主题加载失败可重试，不会停在空白页', (tester) async {
    api.catalogError = Exception('offline');
    await mount(tester);
    expect(find.textContaining('网络开小差'), findsOneWidget);
    expect(find.text('重新加载主题'), findsOneWidget);
    api.catalogError = null;
    await tapText(tester, '重新加载主题');
    expect(find.text('选一个主题'), findsOneWidget);
    expect(api.catalogCalls, 2);
    expect(tester.takeException(), isNull);
  });

  testWidgets('训练期间切换孩子销毁旧进度，退出登录移除题目', (tester) async {
    await mount(tester);
    await tapText(tester, '开始训练');
    await tapText(tester, '选项乙');
    user.change({'id': 28, 'type': 'child', 'age': 6});
    await tester.pumpAndSettle();
    expect(find.text('选一个主题'), findsOneWidget);
    expect(find.text('下一题'), findsNothing);
    await tapText(tester, '开始训练');
    expect(api.createdChildId, 28);
    expect(find.text('⭐ 0'), findsOneWidget);
    user.change(null);
    await tester.pumpAndSettle();
    expect(find.text('去登录'), findsOneWidget);
    expect(find.byType(BrainScene), findsNothing);
    expect(api.completeCalls, 0);
    expect(tester.takeException(), isNull);
  });

  for (final theme in [ChildThemeKey.honey, ChildThemeKey.space]) {
    testWidgets('五种场景在窄屏 ${theme.name} 主题下完整呈现', (tester) async {
      for (final json in brainSceneJson()) {
        await tester.pumpWidget(MaterialApp(
          theme: buildChildTheme(theme),
          home: Scaffold(body: SingleChildScrollView(child: Center(
            child: SizedBox(width: 240, child: BrainScene(
                scene: BrainSceneData.fromJson(json))),
          ))),
        ));
        expect(tester.takeException(), isNull);
        expect(find.text('苹果'), findsWidgets);
        if (json['type'] == 'count') expect(find.text('🍎'), findsNWidgets(3));
        if (json['type'] == 'compare') {
          expect(find.text('左边'), findsOneWidget);
          expect(find.text('右边'), findsOneWidget);
          expect(find.text('🐱'), findsNWidgets(4));
        }
        if (json['type'] == 'sequence') {
          expect(find.text('?'), findsOneWidget);
          expect(find.text('找一找'), findsOneWidget);
        }
      }
    });
  }

  for (final position in BrainPositionScene.positions.entries) {
    testWidgets('方位 ${position.key} 固定在屏幕格位 ${position.value}', (tester) async {
      await tester.pumpWidget(MaterialApp(home: Scaffold(body: Center(
        child: SizedBox(width: 270, child: BrainScene(scene: BrainPositionScene(
          BrainIcon.fromJson(brainApple), BrainIcon.fromJson(brainCat), position.key,
        ))),
      ))));
      expect(find.descendant(of: find.byKey(ValueKey('position-${position.value}')),
          matching: find.text('小猫')), findsOneWidget);
      expect(find.descendant(of: find.byKey(const ValueKey('position-4')),
          matching: find.text('苹果')), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }
}
