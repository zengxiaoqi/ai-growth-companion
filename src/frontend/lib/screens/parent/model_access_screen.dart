import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../components/child_fun_page.dart';
import '../../services/api_service.dart';
import '../../theme/child_theme.dart';

/// 家长端「模型接入」设置页：配置家庭专属 OpenAI 兼容接口。
class ModelAccessScreen extends StatefulWidget {
  const ModelAccessScreen({super.key});

  @override
  State<ModelAccessScreen> createState() => _ModelAccessScreenState();
}

class _ModelAccessScreenState extends State<ModelAccessScreen> {
  final _baseUrlController = TextEditingController();
  final _modelController = TextEditingController();
  final _casualModelController = TextEditingController();
  final _apiKeyController = TextEditingController();

  bool _isLoading = true;
  bool _isSaving = false;
  bool _isTesting = false;
  bool _isClearing = false;
  bool _enabled = true;
  Map<String, dynamic>? _status;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  @override
  void dispose() {
    _baseUrlController.dispose();
    _modelController.dispose();
    _casualModelController.dispose();
    _apiKeyController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _isLoading = true);
    final api = context.read<ApiService>();
    final data = await api.getParentLlmConfig();
    if (!mounted) return;
    setState(() {
      _status = data;
      _enabled = data?['enabled'] == true || data?['configured'] != true;
      _baseUrlController.text = (data?['baseUrl'] ?? '').toString();
      _modelController.text = (data?['model'] ?? '').toString();
      _casualModelController.text = (data?['casualModel'] ?? '').toString();
      _apiKeyController.clear();
      _isLoading = false;
    });
  }

  Map<String, dynamic> _buildPayload({bool includeEmptyKey = false}) {
    final payload = <String, dynamic>{
      'baseUrl': _baseUrlController.text.trim(),
      'model': _modelController.text.trim(),
      'casualModel': _casualModelController.text.trim().isEmpty
          ? null
          : _casualModelController.text.trim(),
      'enabled': _enabled,
    };
    final key = _apiKeyController.text.trim();
    if (key.isNotEmpty || includeEmptyKey) {
      payload['apiKey'] = key;
    }
    return payload;
  }

  void _toast(String message, {bool error = false}) {
    if (!mounted) return;
    final palette = ChildThemePalette.of(context);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: error ? palette.pop : palette.cta,
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    );
  }

  String? _validateForm() {
    final baseUrl = _baseUrlController.text.trim();
    if (baseUrl.isEmpty) return '请填写接口地址';
    if (!baseUrl.startsWith('https://')) return '接口地址必须以 https:// 开头';
    if (_modelController.text.trim().isEmpty) return '请填写模型名称';
    return null;
  }

  Future<void> _save() async {
    final error = _validateForm();
    if (error != null) {
      _toast(error, error: true);
      return;
    }
    setState(() => _isSaving = true);
    try {
      final api = context.read<ApiService>();
      final saved = await api.saveParentLlmConfig(_buildPayload());
      if (!mounted) return;
      setState(() {
        _status = saved;
        _apiKeyController.clear();
        _isSaving = false;
      });
      _toast('已保存');
    } catch (e) {
      if (!mounted) return;
      setState(() => _isSaving = false);
      _toast(_errorMessage(e, fallback: '保存失败'), error: true);
    }
  }

  Future<void> _test() async {
    final baseUrl = _baseUrlController.text.trim();
    if (baseUrl.isNotEmpty && !baseUrl.startsWith('https://')) {
      _toast('接口地址必须以 https:// 开头', error: true);
      return;
    }
    setState(() => _isTesting = true);
    try {
      final api = context.read<ApiService>();
      final payload = <String, dynamic>{};
      if (baseUrl.isNotEmpty) payload['baseUrl'] = baseUrl;
      if (_modelController.text.trim().isNotEmpty) {
        payload['model'] = _modelController.text.trim();
      }
      if (_apiKeyController.text.trim().isNotEmpty) {
        payload['apiKey'] = _apiKeyController.text.trim();
      }
      final result = await api.testParentLlmConfig(payload);
      if (!mounted) return;
      setState(() => _isTesting = false);
      final success = result['success'] == true;
      final message = (result['message'] ?? (success ? '连接成功' : '连接失败')).toString();
      final latency = result['latencyMs'];
      _toast(
        latency != null ? '$message（${latency}ms）' : message,
        error: !success,
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _isTesting = false);
      _toast(_errorMessage(e, fallback: '测试失败'), error: true);
    }
  }

  Future<void> _clear() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('清除配置'),
        content: const Text('确定要清除家庭专属模型配置吗？清除后 AI 对话将使用系统默认模型。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('取消'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('清除'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() => _isClearing = true);
    try {
      final api = context.read<ApiService>();
      await api.deleteParentLlmConfig();
      if (!mounted) return;
      setState(() {
        _status = null;
        _enabled = true;
        _baseUrlController.clear();
        _modelController.clear();
        _casualModelController.clear();
        _apiKeyController.clear();
        _isClearing = false;
      });
      _toast('已清除，恢复使用系统默认模型');
    } catch (e) {
      if (!mounted) return;
      setState(() => _isClearing = false);
      _toast(_errorMessage(e, fallback: '清除失败'), error: true);
    }
  }

  String _errorMessage(Object error, {required String fallback}) {
    try {
      final dynamic response = (error as dynamic).response;
      final dynamic data = response?.data;
      if (data is Map && data['message'] != null) {
        final message = data['message'];
        if (message is List) return message.join('；');
        return message.toString();
      }
    } catch (_) {
      // ignore and use fallback
    }
    return fallback;
  }

  @override
  Widget build(BuildContext context) {
    final palette = ChildThemePalette.of(context);
    return ChildFunPage(
      title: '模型接入',
      subtitle: '配置家庭专属的 AI 模型接口',
      icon: Icons.tune_rounded,
      child: _isLoading
          ? const Padding(
              padding: EdgeInsets.symmetric(vertical: 48),
              child: Center(child: CircularProgressIndicator()),
            )
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _buildStatusCard(palette),
                const SizedBox(height: 16),
                _buildFormCard(palette),
                const SizedBox(height: 16),
                _buildActions(palette),
                const SizedBox(height: 12),
                Text(
                  '接口需为 OpenAI 兼容的 https 地址（例如 https://api.example.com/v1）。'
                  'API Key 加密保存，留空表示保持原有 Key 不变。',
                  style: TextStyle(fontSize: 12, color: palette.ink2),
                ),
              ],
            ),
    );
  }

  Widget _buildStatusCard(ChildThemePalette palette) {
    final configured = _status?['configured'] == true;
    final active = _status?['active'] == true;
    final title = active
        ? '当前使用：自定义模型'
        : configured
            ? '当前使用：系统默认（自定义配置已停用）'
            : '当前使用：系统默认';
    final masked = _status?['apiKeyMasked']?.toString();
    final hasKey = _status?['hasApiKey'] == true;

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: palette.card,
        borderRadius: BorderRadius.circular(palette.radiusLg),
        border: Border.all(color: palette.line.withValues(alpha: 0.25)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                active ? Icons.cloud_done_rounded : Icons.cloud_off_rounded,
                color: active ? palette.cta : palette.ink2,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w700,
                    color: palette.ink,
                  ),
                ),
              ),
            ],
          ),
          if (configured) ...[
            const SizedBox(height: 8),
            Text(
              '已保存 API Key：${hasKey ? (masked ?? '****') : '未设置'}',
              style: TextStyle(fontSize: 12.5, color: palette.ink2),
            ),
          ],
        ],
      ),
    );
  }

  InputDecoration _inputDecoration(
    ChildThemePalette palette,
    String label, {
    String? hint,
  }) {
    return InputDecoration(
      labelText: label,
      hintText: hint,
      filled: true,
      fillColor: palette.paper,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(palette.radiusSm),
      ),
    );
  }

  Widget _buildFormCard(ChildThemePalette palette) {
    final masked = _status?['apiKeyMasked']?.toString();
    final hasKey = _status?['hasApiKey'] == true;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: palette.card,
        borderRadius: BorderRadius.circular(palette.radiusLg),
        border: Border.all(color: palette.line.withValues(alpha: 0.25)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(
            controller: _baseUrlController,
            keyboardType: TextInputType.url,
            autocorrect: false,
            decoration: _inputDecoration(
              palette,
              '接口地址',
              hint: 'https://api.example.com/v1',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _modelController,
            autocorrect: false,
            decoration: _inputDecoration(palette, '模型', hint: '例如 gpt-4o-mini'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _casualModelController,
            autocorrect: false,
            decoration: _inputDecoration(
              palette,
              '闲聊模型（可选）',
              hint: '碎碎念 / 闲聊使用的轻量模型',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _apiKeyController,
            obscureText: true,
            autocorrect: false,
            enableSuggestions: false,
            decoration: _inputDecoration(
              palette,
              'API Key',
              hint: hasKey
                  ? '已保存 ${masked ?? '****'}，留空表示不修改'
                  : '填写服务商提供的 API Key',
            ),
          ),
          const SizedBox(height: 8),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('启用自定义模型'),
            subtitle: const Text('关闭后该家庭仍使用系统默认模型'),
            value: _enabled,
            onChanged: (value) => setState(() => _enabled = value),
          ),
        ],
      ),
    );
  }

  Widget _buildActions(ChildThemePalette palette) {
    return Wrap(
      spacing: 12,
      runSpacing: 12,
      children: [
        FilledButton.icon(
          onPressed: _isSaving ? null : _save,
          icon: _isSaving
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : const Icon(Icons.save_rounded),
          label: const Text('保存'),
        ),
        OutlinedButton.icon(
          onPressed: _isTesting ? null : _test,
          icon: _isTesting
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : const Icon(Icons.wifi_tethering_rounded),
          label: const Text('测试连接'),
        ),
        OutlinedButton.icon(
          onPressed: _isClearing ? null : _clear,
          style: OutlinedButton.styleFrom(foregroundColor: palette.pop),
          icon: const Icon(Icons.delete_outline_rounded),
          label: const Text('清除配置'),
        ),
      ],
    );
  }
}
