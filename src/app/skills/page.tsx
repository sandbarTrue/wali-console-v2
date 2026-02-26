'use client';

import { useState, useEffect } from 'react';
import Card from '@/components/Card';
import StatusDot from '@/components/StatusDot';
import { useConsole } from '@/lib/console-provider';


interface RawSkill {
  name: string;
  description: string;
  source?: string;
  bundled?: boolean;
  filePath?: string;
  baseDir?: string;
  skillKey?: string;
  always?: boolean;
  disabled?: boolean;
  eligible?: boolean;
}

export default function SkillsPage() {
  const { connected, command } = useConsole();
  const [skills, setSkills] = useState<RawSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdate, setLastUpdate] = useState('');
  const [dataSource, setDataSource] = useState<'gateway' | 'http'>('http');
  const [installing, setInstalling] = useState<string | null>(null);

  // Load skills - 通过 Gateway 获取（移除 HTTP 回退）
  useEffect(() => {
    let cancelled = false;

    async function loadFromGateway() {
      if (!connected) return false;
      try {
        const result = await command<{ skills: RawSkill[] }>('main', 'skills.status', {});
        if (result?.skills && !cancelled) {
          setSkills(result.skills);
          setDataSource('gateway');
          setLoading(false);
          setError('');
          return true;
        }
      } catch (err) {
        console.error('Gateway skills.status failed:', err);
      }
      return false;
    }

    async function load() {
      await loadFromGateway();
      if (!cancelled) setLoading(false);
    }

    load();
    const interval = setInterval(load, 60000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [connected, command]);

  // Install skill
  const handleInstall = async (skill: RawSkill) => {
    if (!connected) return;

    setInstalling(skill.name);
    try {
      await command('main', 'skills.install', { name: skill.name });
      // Refresh list
      const result = await command<{ skills: RawSkill[] }>('main', 'skills.status', {});
      if (result?.skills) {
        setSkills(result.skills);
      }
    } catch (err) {
      console.error('Failed to install skill:', err);
    } finally {
      setInstalling(null);
    }
  };

  // Update skill
  const handleUpdate = async (skill: RawSkill) => {
    if (!connected) return;

    setInstalling(skill.name);
    try {
      await command('main', 'skills.update', { name: skill.name });
      // Refresh list
      const result = await command<{ skills: RawSkill[] }>('main', 'skills.status', {});
      if (result?.skills) {
        setSkills(result.skills);
      }
    } catch (err) {
      console.error('Failed to update skill:', err);
    } finally {
      setInstalling(null);
    }
  };

  // 分类规则：
  const isWorkspace = (s: RawSkill) => s.source === 'workspace' || (s.filePath || '').includes('workspace/skills');
  const isBundled = (s: RawSkill) => s.bundled === true || /bundled|builtin/i.test(s.source || '');
  const isActive = (s: RawSkill) => !s.disabled && s.eligible;

  const workspaceSkills = skills.filter(isWorkspace);
  const bundledSkills = skills.filter(isBundled);
  const extraSkills = skills.filter((s) => !isWorkspace(s) && !isBundled(s));
  const activeCount = skills.filter(isActive).length;

  if (loading) return <div className="text-[#8b949e] text-center py-20">加载中...</div>;
  if (error && skills.length === 0) return <div className="text-red-400 text-center py-20">Error: {error}</div>;

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">🧩 Skills 管理</h1>
          <p className="text-sm text-[#8b949e] mt-1">
            共 {skills.length} 个 Skill · {workspaceSkills.length} 工作区 · {bundledSkills.length} 内置 · {extraSkills.length} 扩展 · {activeCount} 活跃
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs self-start bg-purple-500/10 border border-purple-500/30">
          <span className="w-2 h-2 rounded-full animate-pulse bg-purple-400" />
          <span className="font-medium text-purple-400">🟣 Gateway</span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">总 Skills</div>
          <div className="text-3xl font-bold text-white mt-2">{skills.length}</div>
          <div className="text-xs text-[#6e7681] mt-1">{activeCount} 个活跃</div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">工作区 Skills</div>
          <div className="text-3xl font-bold text-purple-400 mt-2">{workspaceSkills.length}</div>
          <div className="text-xs text-[#6e7681] mt-1">workspace/skills/ 目录</div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">内置 Skills</div>
          <div className="text-3xl font-bold text-blue-400 mt-2">{bundledSkills.length}</div>
          <div className="text-xs text-[#6e7681] mt-1">OpenClaw 自带</div>
        </Card>
      </div>

      {/* Workspace Skills */}
      <div>
        <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
          🔧 工作区 Skills
          <span className="text-xs text-[#6e7681] font-normal bg-[#21262d] px-2 py-0.5 rounded-full">{workspaceSkills.length}</span>
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {workspaceSkills.map(skill => (
            <Card key={skill.name} className="border-l-4 border-l-purple-500">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">{skill.name}</h3>
                  <div className="flex items-center gap-1 mt-1 flex-wrap">
                    <span className="text-[10px] px-1.5 py-0.5 rounded border bg-purple-500/10 border-purple-500/30 text-purple-400">工作区</span>
                  </div>
                </div>
                <StatusDot status={isActive(skill) ? 'active' : 'disabled'} size="md" />
              </div>
              <p className="text-xs text-[#8b949e] mb-3 leading-relaxed">{skill.description}</p>
              <div className="text-xs mb-3">
                <span className="text-[#6e7681]">路径</span>
                <div className="text-[#8b949e] mt-0.5 font-mono text-[10px] bg-[#0d1117] rounded px-2 py-1 overflow-x-auto">{skill.filePath || skill.baseDir || '-'}</div>
              </div>
              {/* Action buttons */}
              {connected && (
                <div className="flex items-center gap-2">
                  {/* 仅在存在相应字段时展示操作按钮 */}
                  {(skill as any).updateAvailable && (
                    <button
                      onClick={() => handleUpdate(skill)}
                      disabled={installing === skill.name}
                      className="text-xs px-2 py-1 rounded bg-amber-500/20 text-amber-400 hover:bg-amber-500/30 disabled:opacity-50"
                    >
                      {installing === skill.name ? 'Updating...' : 'Update'}
                    </button>
                  )}
                  {!(skill as any).installed && (
                    <button
                      onClick={() => handleInstall(skill)}
                      disabled={installing === skill.name}
                      className="text-xs px-2 py-1 rounded bg-purple-500/20 text-purple-400 hover:bg-purple-500/30 disabled:opacity-50"
                    >
                      {installing === skill.name ? 'Installing...' : 'Install'}
                    </button>
                  )}
                </div>
              )}
            </Card>
          ))}
        </div>
      </div>

      {/* Built-in Skills */}
      <div>
        <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
          📦 内置 Skills
          <span className="text-xs text-[#6e7681] font-normal bg-[#21262d] px-2 py-0.5 rounded-full">{bundledSkills.length}</span>
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {bundledSkills.map(skill => (
            <Card key={skill.name} className="border-l-4 border-l-blue-500">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">{skill.name}</h3>
                  <div className="flex items-center gap-1 mt-1 flex-wrap">
                    <span className="text-[10px] px-1.5 py-0.5 rounded border bg-blue-500/10 border-blue-500/30 text-blue-400">内置</span>
                  </div>
                </div>
                <StatusDot status={isActive(skill) ? 'active' : 'disabled'} size="md" />
              </div>
              <p className="text-xs text-[#8b949e] mb-3 leading-relaxed">{skill.description}</p>
              <div className="text-xs">
                <span className="text-[#6e7681]">路径</span>
                <div className="text-[#8b949e] mt-0.5 font-mono text-[10px] bg-[#0d1117] rounded px-2 py-1 overflow-x-auto">{skill.filePath || skill.baseDir || '-'}</div>
              </div>
            </Card>
          ))}
        </div>
      </div>

      {/* Extra Skills */}
      {extraSkills.length > 0 && (
        <div>
          <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
            📦 扩展 Skills
            <span className="text-xs text-[#6e7681] font-normal bg-[#21262d] px-2 py-0.5 rounded-full">{extraSkills.length}</span>
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {extraSkills.map(skill => (
              <Card key={skill.name} className="border-l-4 border-l-gray-500">
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-white">{skill.name}</h3>
                    <div className="flex items-center gap-1 mt-1 flex-wrap">
                      <span className="text-[10px] px-1.5 py-0.5 rounded border bg-gray-500/10 border-gray-500/30 text-gray-400">扩展</span>
                    </div>
                  </div>
                  <StatusDot status={isActive(skill) ? 'active' : 'disabled'} size="md" />
                </div>
                <p className="text-xs text-[#8b949e] mb-3 leading-relaxed">{skill.description}</p>
                <div className="text-xs">
                  <span className="text-[#6e7681]">来源</span>
                  <div className="text-[#8b949e] mt-0.5">{skill.source || '-'}</div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
