export interface FlowPlan {
  monthly_credits: number | null;
  s1_credits: number | null;
  s4_credits: number | null;
  renewal_day: number;
  daily_requests: number | null;
  reset_time: string;
}

export interface FlowBalance {
  left: number | null;
  warning: boolean;
}

export interface FlowRemaining {
  flow: FlowBalance & { clips?: number };
  voice: FlowBalance;
}

export interface FlowCounts {
  clips: number;
  credits: number | null;
  voice_period: number;
  voice_today: number;
}

export interface FlowUsageRow extends FlowCounts {
  key: string;
  label: string;
}

export interface FlowUsageReport {
  plan: FlowPlan;
  next_voice_reset: string;
  period_start: string;
  renewal: string;
  days_left: number;
  totals: FlowCounts;
  remaining: FlowRemaining;
  kits: FlowUsageRow[];
  people: FlowUsageRow[];
}
