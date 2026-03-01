'use client';

import CostDashboard from '@/components/CostDashboard';

export default function CostPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">💰 成本</h1>
        <p className="text-sm text-[#8b949e] mt-1">基于 budget-manager.sh 产出的 token 记录汇总</p>
      </div>

      <CostDashboard />
    </div>
  );
}

