import { NextResponse } from 'next/server';

export async function GET() {
  // 迁移后任务数据由 WebSocket 实时推送，这里返回空列表占位
  return NextResponse.json([]);
}
