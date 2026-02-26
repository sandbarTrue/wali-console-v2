'use client';

import { useState, useEffect, useCallback } from 'react';
import { useConsole } from '@/lib/console-provider';
import Card from '@/components/Card';

interface ConfigSchema {
  type: string;
  properties: Record<string, {
    type: string;
    description?: string;
    default?: unknown;
    enum?: string[];
  }>;
}

export default function ConfigPage() {
  const { connected, command } = useConsole();
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [originalConfig, setOriginalConfig] = useState<Record<string, unknown>>({});
  const [schema, setSchema] = useState<ConfigSchema | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);

  // Load config and schema
  useEffect(() => {
    if (!connected) return;

    async function loadConfig() {
      try {
        setLoading(true);
        setError(null);

        // Load config
        const configResult = await command<Record<string, unknown>>('main', 'config.get', {});
        setConfig(configResult || {});
        setOriginalConfig(configResult || {});

        // Load schema
        try {
          const schemaResult = await command<ConfigSchema>('main', 'config.schema', {});
          setSchema(schemaResult);
        } catch {
          // Schema is optional
          setSchema(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load config');
      } finally {
        setLoading(false);
      }
    }

    loadConfig();
  }, [connected, command]);

  // Check if config has changed
  const hasChanges = JSON.stringify(config) !== JSON.stringify(originalConfig);

  // Handle JSON edit
  const handleJsonChange = (value: string) => {
    setSuccess(null);
    try {
      const parsed = JSON.parse(value);
      setConfig(parsed);
      setJsonError(null);
    } catch {
      setJsonError('Invalid JSON');
    }
  };

  // Format JSON
  const formatJson = () => {
    try {
      const formatted = JSON.stringify(config, null, 2);
      setConfig(JSON.parse(formatted));
      setJsonError(null);
    } catch {
      setJsonError('Failed to format');
    }
  };

  // Save config
  const handleSave = async () => {
    if (!hasChanges || jsonError) return;

    try {
      setSaving(true);
      setError(null);
      setSuccess(null);

      await command('main', 'config.set', { config });
      setOriginalConfig(config);
      setSuccess('Configuration saved successfully');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save config');
    } finally {
      setSaving(false);
    }
  };

  // Apply config (reload gateway)
  const handleApply = async () => {
    try {
      setApplying(true);
      setError(null);
      setSuccess(null);

      await command('main', 'config.apply', {});
      setSuccess('Configuration applied. Gateway is reloading...');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply config');
    } finally {
      setApplying(false);
    }
  };

  // Reset to original
  const handleReset = () => {
    setConfig(originalConfig);
    setJsonError(null);
    setSuccess(null);
    setError(null);
  };

  // Auto-dismiss success message
  useEffect(() => {
    if (success) {
      const timer = setTimeout(() => setSuccess(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [success]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-[#8b949e] text-sm">Loading configuration...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">⚙️ 配置管理</h1>
          <p className="text-sm text-[#8b949e] mt-1">
            {hasChanges ? '有未保存的更改' : '所有更改已保存'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {hasChanges && (
            <span className="text-xs px-2 py-1 rounded bg-yellow-500/10 text-yellow-400 border border-yellow-500/30">
              Unsaved changes
            </span>
          )}
        </div>
      </div>

      {/* Error/Success messages */}
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg px-4 py-3 text-red-400 text-sm">
          ❌ {error}
        </div>
      )}
      {success && (
        <div className="bg-green-500/10 border border-green-500/30 rounded-lg px-4 py-3 text-green-400 text-sm">
          ✓ {success}
        </div>
      )}

      {/* Main editor */}
      <Card hover={false}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-white">Configuration JSON</h2>
          <button
            onClick={formatJson}
            className="text-xs px-3 py-1.5 rounded-lg text-[#8b949e] hover:text-white hover:bg-[#21262d]"
          >
            Format
          </button>
        </div>

        <div className="relative">
          <textarea
            value={JSON.stringify(config, null, 2)}
            onChange={e => handleJsonChange(e.target.value)}
            disabled={!connected}
            className={`w-full h-96 bg-[#0d1117] border rounded-lg px-4 py-3 text-sm text-white font-mono resize-none focus:outline-none focus:border-purple-500 disabled:opacity-50 ${
              jsonError ? 'border-red-500' : 'border-[#30363d]'
            }`}
            spellCheck={false}
          />
          {jsonError && (
            <div className="absolute bottom-2 right-2 text-xs text-red-400">
              {jsonError}
            </div>
          )}
        </div>
      </Card>

      {/* Schema reference */}
      {schema && (
        <Card hover={false}>
          <h2 className="text-lg font-semibold text-white mb-4">Schema Reference</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {Object.entries(schema.properties || {}).map(([key, prop]) => (
              <div key={key} className="bg-[#0d1117] rounded-lg p-3 border border-[#21262d]">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-sm font-medium text-white">{key}</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-400 border border-purple-500/30">
                    {prop.type}
                  </span>
                </div>
                {prop.description && (
                  <p className="text-xs text-[#6e7681]">{prop.description}</p>
                )}
                {prop.default !== undefined && (
                  <div className="text-xs text-[#8b949e] mt-1">
                    Default: <code className="text-purple-400">{JSON.stringify(prop.default)}</code>
                  </div>
                )}
                {prop.enum && (
                  <div className="text-xs text-[#8b949e] mt-1">
                    Options: {prop.enum.join(', ')}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={handleSave}
          disabled={!connected || !hasChanges || saving || !!jsonError}
          className="px-4 py-2 rounded-lg bg-purple-500/20 text-purple-400 hover:bg-purple-500/30 disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium"
        >
          {saving ? 'Saving...' : 'Save'}
        </button>

        <button
          onClick={handleApply}
          disabled={!connected || applying || hasChanges}
          className="px-4 py-2 rounded-lg bg-green-500/20 text-green-400 hover:bg-green-500/30 disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium"
        >
          {applying ? 'Applying...' : 'Apply & Reload'}
        </button>

        {hasChanges && (
          <button
            onClick={handleReset}
            className="px-4 py-2 rounded-lg text-[#8b949e] hover:text-white hover:bg-[#21262d] text-sm font-medium"
          >
            Reset
          </button>
        )}
      </div>

      {/* Help text */}
      <Card hover={false}>
        <h2 className="text-lg font-semibold text-white mb-3">💡 操作说明</h2>
        <div className="space-y-2 text-sm text-[#8b949e]">
          <p><strong className="text-white">Save</strong>: 保存配置到配置文件，但不会立即生效</p>
          <p><strong className="text-white">Apply & Reload</strong>: 使配置生效，会重新加载 Gateway（需要先 Save）</p>
          <p><strong className="text-white">Reset</strong>: 放弃当前修改，恢复到上次保存的配置</p>
        </div>
      </Card>
    </div>
  );
}
