'use client';

import { useState, useEffect } from 'react';
import Card from '@/components/Card';
import StatusDot from '@/components/StatusDot';
import { useGateway } from '@/lib/gateway-provider';

const STATS_API = 'https://junaitools.com/wali-api/stats.json';

interface Skill {
  name: string;
  type: 'custom' | 'builtin';
  status: string;
  description: string;
  path: string;
  version?: string;
  installed?: boolean;
  updateAvailable?: boolean;
}

export default function SkillsPage() {
  const { connected, request } = useGateway();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdate, setLastUpdate] = useState('');
  const [dataSource, setDataSource] = useState<'gateway' | 'http'>('http');
  const [installing, setInstalling] = useState<string | null>(null);

  // Load skills - prefer Gateway, fallback to HTTP
  useEffect(() => {
    let cancelled = false;

    async function loadFromGateway() {
      if (!connected) return false;
      try {
        const result = await request<{ skills: Skill[] }>('skills.status', {});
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

    async function loadFromHttp() {
      try {
        const res = await fetch(`${STATS_API}?t=${Date.now()}`);
        if (!res.ok) throw new Error('Failed to fetch');
        const data = await res.json();
        if (cancelled) return;
        setSkills(data.skills || []);
        setLastUpdate(data.generated_at || '');
        setDataSource('http');
        setError('');
      } catch (e: unknown) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Unknown error');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    async function load() {
      const gatewayOk = await loadFromGateway();
      if (!gatewayOk) {
        await loadFromHttp();
      }
    }

    load();
    const interval = setInterval(load, 60000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [connected, request]);

  // Install skill
  const handleInstall = async (skill: Skill) => {
    if (!connected) return;

    setInstalling(skill.name);
    try {
      await request('skills.install', { name: skill.name });
      // Refresh list
      const result = await request<{ skills: Skill[] }>('skills.status', {});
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
  const handleUpdate = async (skill: Skill) => {
    if (!connected) return;

    setInstalling(skill.name);
    try {
      await request('skills.update', { name: skill.name });
      // Refresh list
      const result = await request<{ skills: Skill[] }>('skills.status', {});
      if (result?.skills) {
        setSkills(result.skills);
      }
    } catch (err) {
      console.error('Failed to update skill:', err);
    } finally {
      setInstalling(null);
    }
  };

  const customSkills = skills.filter(s => s.type === 'custom');
  const builtinSkills = skills.filter(s => s.type === 'builtin');
  const activeCount = skills.filter(s => s.status === 'active').length;

  if (loading) return <div className="text-[#8b949e] text-center py-20">加载中...</div>;
  if (error && skills.length === 0) return <div className="text-red-400 text-center py-20">Error: {error}</div>;

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">🧩 Skills 管理</h1>
          <p className="text-sm text-[#8b949e] mt-1">
            共 {skills.length} 个 Skill · {customSkills.length} 自定义 · {builtinSkills.length} 内置 · {activeCount} 活跃
          </p>
        </div>
        <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs self-start ${
          dataSource === 'gateway'
            ? 'bg-purple-500/10 border border-purple-500/30'
            : 'bg-green-500/10 border border-green-500/30'
        }`}>
          <span className={`w-2 h-2 rounded-full animate-pulse ${
            dataSource === 'gateway' ? 'bg-purple-400' : 'bg-green-400'
          }`} />
          <span className={`font-medium ${
            dataSource === 'gateway' ? 'text-purple-400' : 'text-green-400'
          }`}>
            {dataSource === 'gateway' ? '🟣 Gateway' : '🟢 HTTP'}
          </span>
          {lastUpdate && dataSource === 'http' && (
            <span className="text-[#6e7681] ml-1">· {new Date(lastUpdate).toLocaleTimeString('zh-CN')}</span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">总 Skills</div>
          <div className="text-3xl font-bold text-white mt-2">{skills.length}</div>
          <div className="text-xs text-[#6e7681] mt-1">{activeCount} 个活跃</div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">自定义 Skills</div>
          <div className="text-3xl font-bold text-purple-400 mt-2">{customSkills.length}</div>
          <div className="text-xs text-[#6e7681] mt-1">workspace/skills/ 目录</div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">内置 Skills</div>
          <div className="text-3xl font-bold text-blue-400 mt-2">{builtinSkills.length}</div>
          <div className="text-xs text-[#6e7681] mt-1">OpenClaw 自带</div>
        </Card>
      </div>

      {/* Custom Skills */}
      <div>
        <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
          🔧 自定义 Skills
          <span className="text-xs text-[#6e7681] font-normal bg-[#21262d] px-2 py-0.5 rounded-full">{customSkills.length}</span>
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {customSkills.map(skill => (
            <Card key={skill.name} className="border-l-4 border-l-purple-500">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">{skill.name}</h3>
                  <div className="flex items-center gap-1 mt-1 flex-wrap">
                    <span className="text-[10px] px-1.5 py-0.5 rounded border bg-purple-500/10 border-purple-500/30 text-purple-400">自定义</span>
                    {skill.version && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#21262d] text-[#6e7681]">v{skill.version}</span>
                    )}
                  </div>
                </div>
                <StatusDot status={skill.status === 'active' ? 'active' : 'disabled'} size="md" />
              </div>
              <p className="text-xs text-[#8b949e] mb-3 leading-relaxed">{skill.description}</p>
              <div className="text-xs mb-3">
                <span className="text-[#6e7681]">路径</span>
                <div className="text-[#8b949e] mt-0.5 font-mono text-[10px] bg-[#0d1117] rounded px-2 py-1 overflow-x-auto">{skill.path}</div>
              </div>
              {/* Action buttons */}
              {connected && (
                <div className="flex items-center gap-2">
                  {skill.updateAvailable && (
                    <button
                      onClick={() => handleUpdate(skill)}
                      disabled={installing === skill.name}
                      className="text-xs px-2 py-1 rounded bg-amber-500/20 text-amber-400 hover:bg-amber-500/30 disabled:opacity-50"
                    >
                      {installing === skill.name ? 'Updating...' : 'Update'}
                    </button>
                  )}
                  {!skill.installed && (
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
          <span className="text-xs text-[#6e7681] font-normal bg-[#21262d] px-2 py-0.5 rounded-full">{builtinSkills.length}</span>
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {builtinSkills.map(skill => (
            <Card key={skill.name} className="border-l-4 border-l-blue-500">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">{skill.name}</h3>
                  <div className="flex items-center gap-1 mt-1 flex-wrap">
                    <span className="text-[10px] px-1.5 py-0.5 rounded border bg-blue-500/10 border-blue-500/30 text-blue-400">内置</span>
                    {skill.version && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#21262d] text-[#6e7681]">v{skill.version}</span>
                    )}
                  </div>
                </div>
                <StatusDot status={skill.status === 'active' ? 'active' : 'disabled'} size="md" />
              </div>
              <p className="text-xs text-[#8b949e] mb-3 leading-relaxed">{skill.description}</p>
              <div className="text-xs">
                <span className="text-[#6e7681]">路径</span>
                <div className="text-[#8b949e] mt-0.5 font-mono text-[10px] bg-[#0d1117] rounded px-2 py-1 overflow-x-auto">{skill.path}</div>
              </div>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
