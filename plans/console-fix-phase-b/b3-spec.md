# Phase B3: 所有页面 HTTP API fallback

## 目标
为 Skills、Cron、Config、模型监控等页面添加 HTTP API fallback，当 WebSocket 断开时自动降级到 HTTP API。

## 需要修改的页面

### 1. Skills 页面 (`/dash/skills/`)
- 当前：只依赖 Hub WebSocket 推送
- 改为：WebSocket 优先，断开时调用 `/api/skills/` HTTP API
- API 需要创建：读取 `/root/.openclaw/workspace/skills` 目录

### 2. Cron 页面 (`/dash/crons/`)
- 当前：只依赖 Hub WebSocket 推送
- 改为：WebSocket 优先，断开时调用 `/api/crons/` HTTP API
- API 需要创建：调用 OpenClaw Gateway 的 cron.list 方法

### 3. Config 页面 (`/dash/config/`)
- 当前：只依赖 Hub WebSocket 推送
- 改为：WebSocket 优先，断开时调用 `/api/config/` HTTP API
- API 需要创建：读取 `/root/.openclaw/openclaw.json`

### 4. 模型监控页面 (`/dash/models/`)
- 当前：只依赖 Hub WebSocket 推送
- 改为：WebSocket 优先，断开时调用 `/api/models/` HTTP API
- API 需要创建：从 OpenClaw Gateway 获取模型列表

## 实现模式

所有页面使用统一的 fallback 模式：

```typescript
const [data, setData] = useState(null);
const [source, setSource] = useState<'websocket' | 'http'>('websocket');

useEffect(() => {
  // 1. 尝试从 WebSocket 获取数据
  const ws = connectToHub();
  
  ws.on('data', (d) => {
    setData(d);
    setSource('websocket');
  });
  
  ws.on('disconnect', () => {
    // 2. WebSocket 断开，fallback 到 HTTP API
    fetch('/api/xxx')
      .then(r => r.json())
      .then(d => {
        setData(d);
        setSource('http');
      });
  });
  
  // 3. 如果 WebSocket 5 秒内没有数据，也 fallback
  const timer = setTimeout(() => {
    if (!data) {
      fetch('/api/xxx')
        .then(r => r.json())
        .then(d => {
          setData(d);
          setSource('http');
        });
    }
  }, 5000);
  
  return () => clearTimeout(timer);
}, []);
```

## 需要创建的 API

### `/api/skills/route.ts`
```typescript
import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';

export async function GET() {
  const skillsDir = '/root/.openclaw/workspace/skills';
  const dirs = fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);
  
  const skills = dirs.map(name => ({
    id: name,
    name,
    enabled: true,
    path: path.join(skillsDir, name)
  }));
  
  return NextResponse.json(skills);
}
```

### `/api/crons/route.ts`
```typescript
import { NextResponse } from 'next/server';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export async function GET() {
  try {
    const { stdout } = await execAsync('openclaw cron list --json');
    const crons = JSON.parse(stdout);
    return NextResponse.json(crons);
  } catch {
    return NextResponse.json([]);
  }
}
```

### `/api/config/route.ts`
```typescript
import fs from 'node:fs';
import { NextResponse } from 'next/server';

export async function GET() {
  try {
    const config = JSON.parse(fs.readFileSync('/root/.openclaw/openclaw.json', 'utf-8'));
    return NextResponse.json(config);
  } catch {
    return NextResponse.json({ error: 'config_not_found' }, { status: 404 });
  }
}
```

### `/api/models/route.ts`
```typescript
import { NextResponse } from 'next/server';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export async function GET() {
  try {
    const { stdout } = await execAsync('openclaw models --json');
    const models = JSON.parse(stdout);
    return NextResponse.json(models);
  } catch {
    return NextResponse.json([]);
  }
}
```

## 验收标准

1. Hub 运行时，所有页面使用 WebSocket 数据
2. Hub 停止后，所有页面自动 fallback 到 HTTP API
3. 页面显示数据来源（WebSocket / HTTP）
4. 数据数量与实际一致（Skills 40+, Cron 3, Config 有内容, Models 10+）
