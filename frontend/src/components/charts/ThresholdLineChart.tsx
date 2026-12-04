// ThresholdLineChart – bars for values with a dashed line for a threshold (e.g., acceptable mortality rate)
import React from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceLine,
  } from 'recharts';
import { GlassTooltip } from './GlassTooltip';
import { useMediaQuery } from '../../utils/useMediaQuery';
import { palette, grid, axis, animation, semantic } from './chartTheme';

interface ThresholdLineChartProps {
  data: any[]; // expects {label, value}
  threshold: number; // y‑value for the dashed line
  thresholdLabel?: string;
  barColor?: string;
}

export const ThresholdLineChart: React.FC<ThresholdLineChartProps> = ({
  data,
  threshold,
  thresholdLabel,
  barColor = palette.coral,
}) => {
  const compact = useMediaQuery('(max-width: 767px)');
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  return (
    <ResponsiveContainer width="100%" height={compact ? 220 : 240}>
      <BarChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke={grid.stroke} strokeWidth={grid.strokeWidth} />
        <XAxis dataKey="label" interval={compact ? 'preserveStartEnd' : 0} minTickGap={compact ? 18 : 5} tick={{ fontSize: compact ? 10 : 12, fill: axis.tickColor }} axisLine={false} tickLine={false} />
        <YAxis tick={false} axisLine={false} tickLine={false} />
        <Tooltip content={<GlassTooltip />} />
        <Legend verticalAlign={compact ? 'bottom' : 'top'} height={compact ? 30 : 36} wrapperStyle={{ fontSize: compact ? 11 : 12 }} />
        <ReferenceLine
          y={threshold}
          stroke={semantic.previous}
          strokeDasharray="4 4"
          ifOverflow="extendDomain"
          label={thresholdLabel}
        />
        <Bar dataKey="value" fill={barColor} radius={[4, 4, 0, 0]} isAnimationActive={!reduceMotion} animationDuration={animation.duration} animationEasing={animation.easing} />
      </BarChart>
    </ResponsiveContainer>
  );
};
