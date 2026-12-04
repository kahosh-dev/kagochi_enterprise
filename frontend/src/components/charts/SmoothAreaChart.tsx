import React from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { GlassTooltip } from './GlassTooltip';
import { useMediaQuery } from '../../utils/useMediaQuery';
import { palette, grid, axis} from './chartTheme';

interface SmoothAreaChartProps {
  data: any[];
  xKey?: string;
  yKey?: string;
  name?: string;
  unit?: string;
  color?: string; // hex color for area line and fill
}

export const SmoothAreaChart: React.FC<SmoothAreaChartProps> = ({
  data,
  xKey = 'label',
  yKey = 'value',
  name = '',
  unit = '',
  color,
}) => {
  const compact = useMediaQuery('(max-width: 767px)');
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const lineColor = color || palette.purple;
  const gradientId = `areaGrad-${lineColor.replace('#', '')}`;

  return (
    <ResponsiveContainer width="100%" height={compact ? 220 : 240}>
      <AreaChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor={lineColor} stopOpacity={0.3} />
            <stop offset="95%" stopColor={lineColor} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={grid.stroke} strokeWidth={grid.strokeWidth} />
        <XAxis
          dataKey={xKey}
          tick={{ fontSize: compact ? 10 : 12, fill: axis.tickColor }}
          axisLine={false}
          tickLine={false}
          interval={compact ? 'preserveStartEnd' : 0}
          minTickGap={compact ? 18 : 5}
        />
        <YAxis tick={false} axisLine={false} tickLine={false} />
       <Tooltip content={<GlassTooltip defaultUnit={unit} />} />
        {name && (
          <Legend
            verticalAlign={compact ? 'bottom' : 'top'}
            height={compact ? 30 : 36}
            wrapperStyle={{ fontSize: compact ? 11 : 12 }}
          />
        )}
        <Area
          type="monotone"
          name={name || undefined}
          dataKey={yKey}
          stroke={lineColor}
          fillOpacity={1}
          fill={`url(#${gradientId})`}
          strokeWidth={2}
          dot={false}
          isAnimationActive={!reduceMotion}
          animationDuration={220}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
};
