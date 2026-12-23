import { useEffect, useState } from 'react';
import { formatUsd, type AiFeature, type LeadAiCost } from '../shared/ai-cost';
import { api } from './api';
import './AiCostSettings.css';

export function LeadAiCostLine({ base, refresh }: { base: string; refresh: number }) {
  const [data, setData] = useState<LeadAiCost | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<LeadAiCost>(base + '/ai-cost')
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [base, refresh]);

  if (!data) return null;

  return (
    <p className="ai-cost-lead-line">
      AI cost for this company: <strong>{leadCostDetail(data)}</strong>
    </p>
  );
}

export function leadCostDetail(data: LeadAiCost) {
  const unitsOf = (feature: AiFeature) =>
    data.by_feature.reduce((sum, row) => sum + (row.feature === feature ? row.units : 0), 0);

  let detail: string;
  if (data.cost_usd !== null) {
    detail = `${formatUsd(data.cost_usd)} (script ${unitsOf('video_script') + unitsOf('intro_video_script')}, storyboard ${unitsOf('intro_video_storyboard')}, image ${unitsOf('company_image')}, video ${unitsOf('video')})`;
  } else if (data.input_tokens > 0 || data.output_tokens > 0) {
    detail = `tokens only (${data.input_tokens.toLocaleString('en-US')} in, ${data.output_tokens.toLocaleString('en-US')} out)`;
  } else if (data.events.length > 0) {
    detail = 'Not priced';
  } else {
    detail = 'none yet';
  }

  return detail;
}
