import 'package:flutter/material.dart';

import '../../models/brain_training.dart';
import '../../theme/child_theme.dart';

class BrainScene extends StatelessWidget {
  const BrainScene({super.key, required this.scene});
  final BrainSceneData scene;

  Widget _tile(BuildContext context, BrainIcon item) => Container(
    width: 72,
    constraints: const BoxConstraints(minHeight: 84),
    padding: const EdgeInsets.all(6),
    decoration: BoxDecoration(
      color: ChildThemePalette.of(context).soft,
      borderRadius: BorderRadius.circular(16),
    ),
    child: Column(mainAxisSize: MainAxisSize.min, children: [
      ExcludeSemantics(child: Text(item.icon, style: const TextStyle(fontSize: 32))),
      Text(item.name, textAlign: TextAlign.center),
    ]),
  );

  Widget _group(BuildContext context, BrainCountGroup group) => Wrap(
    alignment: WrapAlignment.center, spacing: 8, runSpacing: 8,
    children: List.generate(group.count, (_) => _tile(context, group.item)),
  );

  @override
  Widget build(BuildContext context) {
    final data = scene;
    if (data is BrainCountScene) return _group(context, data.group);
    if (data is BrainCompareScene) {
      return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        for (final entry in [MapEntry('左边', data.left), MapEntry('右边', data.right)])
          Expanded(child: Padding(
            padding: const EdgeInsets.all(4),
            child: Column(children: [
              Text(entry.key, style: const TextStyle(fontWeight: FontWeight.bold)),
              const SizedBox(height: 8),
              _group(context, entry.value),
            ]),
          )),
      ]);
    }
    if (data is BrainCardsScene) {
      return Wrap(alignment: WrapAlignment.center, spacing: 8, runSpacing: 8,
          children: data.items.map((item) => _tile(context, item)).toList());
    }
    if (data is BrainSequenceScene) {
      return Column(children: [
        if (data.target != null) ...[
          const Text('找一找'),
          _tile(context, data.target!),
          const SizedBox(height: 12),
        ],
        Wrap(alignment: WrapAlignment.center, spacing: 8, runSpacing: 8,
          children: data.items.map((item) => item != null
            ? _tile(context, item)
            : Semantics(label: '待补空位', child: Container(
                width: 72, height: 84, alignment: Alignment.center,
                decoration: BoxDecoration(
                  border: Border.all(color: ChildThemePalette.of(context).pop, width: 2),
                  borderRadius: BorderRadius.circular(16),
                ),
                child: const ExcludeSemantics(child: Text('?', style: TextStyle(fontSize: 36))),
              )),
          ).toList(),
        ),
      ]);
    }
    if (data is BrainPositionScene) {
      // 固定屏幕坐标，不受文字方向或 Wrap 换行影响。
      return Semantics(label: '方位图，以屏幕为准', child: Directionality(
        textDirection: TextDirection.ltr,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          for (var row = 0; row < 3; row++)
            IntrinsicHeight(child: Row(crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (var col = 0; col < 3; col++)
                  Expanded(child: Container(
                    key: ValueKey('position-${row * 3 + col}'),
                    constraints: const BoxConstraints(minHeight: 92),
                    alignment: Alignment.center,
                    padding: const EdgeInsets.all(2),
                    child: row * 3 + col == 4
                        ? _tile(context, data.anchor)
                        : row * 3 + col == BrainPositionScene.positions[data.position]
                            ? _tile(context, data.item) : null,
                  )),
              ],
            )),
        ]),
      ));
    }
    return const Text('暂时无法显示这道题，请回首页重新开始。');
  }
}
