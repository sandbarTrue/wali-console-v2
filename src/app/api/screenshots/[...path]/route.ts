import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function screenshotsRoot(): string {
  return path.join(process.cwd(), 'verify', 'screenshots');
}

function isSafeSegment(seg: string): boolean {
  // 只允许文件/目录名：字母数字 + 常见分隔符，避免路径穿越
  return /^[a-zA-Z0-9._-]+$/.test(seg);
}

function contentTypeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    default:
      return 'application/octet-stream';
  }
}

export async function GET(_req: NextRequest, ctx: { params: { path: string[] } }) {
  const parts = Array.isArray(ctx?.params?.path) ? ctx.params.path : [];
  if (parts.length === 0) {
    return NextResponse.json({ error: 'path_required' }, { status: 400 });
  }
  if (parts.some((p) => typeof p !== 'string' || !isSafeSegment(p))) {
    return NextResponse.json({ error: 'invalid_path' }, { status: 400 });
  }

  const root = screenshotsRoot();
  const abs = path.resolve(root, ...parts);
  const rootAbs = path.resolve(root);
  if (!abs.startsWith(rootAbs + path.sep) && abs !== rootAbs) {
    return NextResponse.json({ error: 'invalid_path' }, { status: 400 });
  }

  try {
    const buf = await fs.readFile(abs);
    const ext = path.extname(abs);
    return new NextResponse(buf, {
      status: 200,
      headers: {
        'Content-Type': contentTypeForExt(ext),
        'Cache-Control': 'no-store',
      },
    });
  } catch (e: any) {
    if (e?.code === 'ENOENT') return NextResponse.json({ error: 'not_found' }, { status: 404 });
    return NextResponse.json({ error: 'read_failed' }, { status: 500 });
  }
}

