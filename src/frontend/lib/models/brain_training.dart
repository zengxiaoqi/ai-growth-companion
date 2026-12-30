/// 脑力训练 API 的快照与结算契约；不在客户端生成题目或分数。
class BrainChoice {
  final String id;
  final String name;

  const BrainChoice(this.id, this.name);

  factory BrainChoice.fromJson(Map<String, dynamic> json) =>
      BrainChoice(json['id'] as String, json['name'] as String);
}

class BrainCatalog {
  final int questionsPerAttempt;
  final List<BrainChoice> themes;
  final List<BrainChoice> difficulties;

  BrainCatalog.fromJson(Map<String, dynamic> json)
      : questionsPerAttempt = json['questionsPerAttempt'] as int,
        themes = List.unmodifiable((json['themes'] as List).map(
            (e) => BrainChoice.fromJson(Map<String, dynamic>.from(e as Map)))),
        difficulties = List.unmodifiable((json['difficulties'] as List).map(
            (e) => BrainChoice.fromJson(Map<String, dynamic>.from(e as Map)))) {
    if (questionsPerAttempt != 5 || themes.isEmpty || difficulties.isEmpty) {
      throw const FormatException('训练主题数据不完整');
    }
  }
}

class BrainIcon {
  final String icon;
  final String name;

  BrainIcon.fromJson(Map<String, dynamic> json)
      : icon = json['icon'] as String,
        name = json['name'] as String;
}

class BrainCountGroup {
  final BrainIcon item;
  final int count;

  BrainCountGroup.fromJson(Map<String, dynamic> json)
      : item = BrainIcon.fromJson(
            Map<String, dynamic>.from(json['item'] as Map)),
        count = json['count'] as int {
    if (count < 1 || count > 10) {
      throw const FormatException('图标数量无效');
    }
  }
}

/// 受控场景联合类型，未知类型交由页面显示可重试错误。
sealed class BrainSceneData {
  const BrainSceneData();

  factory BrainSceneData.fromJson(Map<String, dynamic> json) {
    BrainIcon icon(String key) => BrainIcon.fromJson(
        Map<String, dynamic>.from(json[key] as Map));
    switch (json['type']) {
      case 'count':
        return BrainCountScene(BrainCountGroup.fromJson(json));
      case 'compare':
        return BrainCompareScene(
          BrainCountGroup.fromJson(Map<String, dynamic>.from(json['left'] as Map)),
          BrainCountGroup.fromJson(Map<String, dynamic>.from(json['right'] as Map)),
        );
      case 'cards':
        return BrainCardsScene(List.unmodifiable((json['items'] as List).map(
            (e) => BrainIcon.fromJson(Map<String, dynamic>.from(e as Map)))));
      case 'sequence':
        return BrainSequenceScene(
          List.unmodifiable((json['items'] as List).map((e) => e == null
              ? null
              : BrainIcon.fromJson(Map<String, dynamic>.from(e as Map)))),
          json['target'] == null ? null : icon('target'),
        );
      case 'relative_position':
        final position = json['position'] as String;
        if (!BrainPositionScene.positions.containsKey(position)) {
          throw const FormatException('方位无效');
        }
        return BrainPositionScene(icon('anchor'), icon('item'), position);
      default:
        throw const FormatException('暂不支持这个题型');
    }
  }
}

class BrainCountScene extends BrainSceneData {
  final BrainCountGroup group;
  const BrainCountScene(this.group);
}

class BrainCompareScene extends BrainSceneData {
  final BrainCountGroup left;
  final BrainCountGroup right;
  const BrainCompareScene(this.left, this.right);
}

class BrainCardsScene extends BrainSceneData {
  final List<BrainIcon> items;
  const BrainCardsScene(this.items);
}

class BrainSequenceScene extends BrainSceneData {
  final List<BrainIcon?> items;
  final BrainIcon? target;
  const BrainSequenceScene(this.items, this.target);
}

class BrainPositionScene extends BrainSceneData {
  static const positions = <String, int>{
    'topLeft': 0, 'top': 1, 'topRight': 2, 'left': 3,
    'right': 5, 'bottomLeft': 6, 'bottom': 7, 'bottomRight': 8,
  };
  final BrainIcon anchor;
  final BrainIcon item;
  final String position;
  const BrainPositionScene(this.anchor, this.item, this.position);
}

class BrainOption {
  final String label;
  final String? icon;
  BrainOption.fromJson(Map<String, dynamic> json)
      : label = json['label'] as String,
        icon = json['icon'] as String?;
}

class BrainQuestion {
  final int questionIndex;
  final String prompt;
  final String speakText;
  final BrainSceneData scene;
  final List<BrainOption> options;
  final int correctIndex;
  final String hint;

  BrainQuestion.fromJson(Map<String, dynamic> json)
      : questionIndex = json['questionIndex'] as int,
        prompt = json['prompt'] as String,
        speakText = json['speakText'] as String,
        scene = BrainSceneData.fromJson(
            Map<String, dynamic>.from(json['scene'] as Map)),
        options = List.unmodifiable((json['options'] as List).map(
            (e) => BrainOption.fromJson(Map<String, dynamic>.from(e as Map)))),
        correctIndex = json['correctIndex'] as int,
        hint = json['hint'] as String {
    if (options.length < 2 || correctIndex < 0 || correctIndex >= options.length) {
      throw const FormatException('题目选项无效');
    }
  }
}

class BrainAttempt {
  final String attemptId;
  final List<BrainQuestion> questions;

  BrainAttempt.fromJson(Map<String, dynamic> json)
      : attemptId = json['attemptId'] as String,
        questions = List.unmodifiable((json['questions'] as List).map(
            (e) => BrainQuestion.fromJson(Map<String, dynamic>.from(e as Map)))) {
    final indices = questions.map((q) => q.questionIndex).toSet();
    if (attemptId.isEmpty || questions.length != 5 ||
        indices.length != 5 || !indices.containsAll([0, 1, 2, 3, 4])) {
      throw const FormatException('训练题目不完整');
    }
  }
}

class BrainAnswer {
  final int questionIndex;
  final int selectedIndex;
  final bool firstCorrect;
  final int retries;

  const BrainAnswer({required this.questionIndex, required this.selectedIndex,
    required this.firstCorrect, this.retries = 0});

  BrainAnswer retry() => BrainAnswer(
      questionIndex: questionIndex, selectedIndex: selectedIndex,
      firstCorrect: firstCorrect, retries: retries + 1);

  Map<String, dynamic> toJson() => {
    'questionIndex': questionIndex, 'selectedIndex': selectedIndex,
    'firstCorrect': firstCorrect, 'retries': retries,
  };
}

class BrainCompletion {
  final List<BrainAnswer> answers;
  final int durationSec;
  BrainCompletion(List<BrainAnswer> answers, this.durationSec)
      : answers = List.unmodifiable(answers);

  Map<String, dynamic> toJson() => {
    'answers': answers.map((a) => a.toJson()).toList(),
    'durationSec': durationSec,
  };
}

class BrainResult {
  final int score;
  final int firstCorrectCount;
  final int totalQuestions;
  final int wrongCount;
  final int pointsAwarded;

  BrainResult.fromJson(Map<String, dynamic> json)
      : score = json['score'] as int,
        firstCorrectCount = json['firstCorrectCount'] as int,
        totalQuestions = json['totalQuestions'] as int,
        wrongCount = json['wrongCount'] as int,
        pointsAwarded = json['pointsAwarded'] as int;
}
