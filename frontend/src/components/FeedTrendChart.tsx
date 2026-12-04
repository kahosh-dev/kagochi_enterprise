import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  ReferenceLine,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button, Segmented } from "./ui";
import { formatDisplayDate } from "../utils/datePeriod";
import { useMediaQuery } from "../utils/useMediaQuery";
import "./FeedTrendChart.css";

export interface FeedTrendItem {
  feedType: string;
  category: string;
  quantity: number;
  unit: string;
  kg: number | null;
  cost: number;
}

export interface FeedTrendPoint {
  date: string;
  concentrates: number;
  fodder: number;
  commercial: number;
  cost: number;
  kg: number | null;
  items: FeedTrendItem[];
}

type Metric = "cost" | "quantity" | "kg";

const CATEGORY_LABELS = {
  concentrates: "Concentrates",
  fodder: "Fodder",
  commercial: "Commercial",
};

function FeedTooltip({ active, payload }: {
  active?: boolean;
  payload?: Array<{ payload?: FeedTrendPoint }>;
}) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div className="kf-feed-trend-tooltip">
      <strong>{formatDisplayDate(point.date)}</strong>
      {point.items.length === 0 ? <span>No feed recorded</span> : point.items.map((item, index) => (
        <span key={`${item.feedType}-${index}`}>
          {item.feedType}: {item.quantity} {item.unit} · {item.kg === null ? "— kg" : `${item.kg.toFixed(1)} kg`} · KES {item.cost.toLocaleString()}
        </span>
      ))}
    </div>
  );
}

function WeekdayTick({
  x = 0,
  y = 0,
  payload,
  today,
}: {
  x?: number;
  y?: number;
  payload?: { value?: string };
  today: string;
}) {
  const date = String(payload?.value ?? "");
  const label = new Date(`${date}T12:00:00Z`).toLocaleDateString("en", {
    weekday: "narrow",
    timeZone: "Africa/Nairobi",
  });
  return (
    <text
      x={x}
      y={y + 14}
      textAnchor="middle"
      fill={date === today ? "var(--kf-green-600)" : "var(--kf-muted)"}
      fontWeight={date === today ? 700 : 400}
      fontSize={12}
    >
      {label}
    </text>
  );
}

function niceIntegerTicks(values: number[]): number[] {
  const max = Math.max(5, ...values.filter(Number.isFinite));
  const step = Math.max(1, Math.ceil(max / 4));
  return Array.from(new Set([0, step, step * 2, step * 3, step * 4]));
}

export default function FeedTrendChart({
  data,
  loading,
  today,
  onAddRecord,
}: {
  data: FeedTrendPoint[];
  loading: boolean;
  today: string;
  onAddRecord: () => void;
}) {
  const [metric, setMetric] = useState<Metric>("cost");
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const chartData = useMemo(() => data.map((point) => {
    const categories = point.items.reduce(
      (totals, item) => {
        const category = item.category.toLowerCase();
        const key = category.includes("fodder") || category.includes("roughage")
          ? "fodder"
          : category.includes("commercial") || category.includes("complete")
            ? "commercial"
            : "concentrates";
        const value = metric === "cost" ? item.cost : metric === "kg" ? item.kg ?? 0 : item.quantity;
        totals[key] += value;
        return totals;
      },
      { concentrates: 0, fodder: 0, commercial: 0 },
    );
    if (metric === "kg" && point.kg === null) {
      categories.concentrates = 0;
      categories.fodder = 0;
      categories.commercial = 0;
    }
    return { ...point, ...categories, metricTotal: categories.concentrates + categories.fodder + categories.commercial };
  }), [data, metric]);
  const ticks = niceIntegerTicks(chartData.map((point) => point.metricTotal));
  const axisTop = ticks[ticks.length - 1] ?? 5;
  const costTicks = niceIntegerTicks(data.map((point) => point.cost));
  const costAxisTop = costTicks[costTicks.length - 1] ?? 5;
  const totalCost = data.reduce((sum, point) => sum + point.cost, 0);
  const totalKnownKg = data.reduce((sum, point) => sum + (point.kg ?? 0), 0);
  const averages = {
    concentrates: chartData.reduce((sum, point) => sum + point.concentrates, 0) / 7,
    fodder: chartData.reduce((sum, point) => sum + point.fodder, 0) / 7,
    commercial: chartData.reduce((sum, point) => sum + point.commercial, 0) / 7,
    cost: data.reduce((sum, point) => sum + point.cost, 0) / 7,
  };
  const summaryLabel = `Feed trend for 7 days: ${formatCurrencyValue(totalCost)} total cost, ${data.some((point) => point.kg === null) ? "some kg unknown" : `${totalKnownKg.toFixed(1)} kg`}.`;

  return (
    <section className="kf-feed-trend" aria-label={summaryLabel}>
      <div className="kf-feed-trend-toolbar">
        <div>
          <strong>Last 7 days</strong>
          <span>Feed by category with total cost</span>
        </div>
        <Segmented
          label="Feed trend metric"
          options={[
            { value: "cost", label: "Cost (KES)" },
            { value: "quantity", label: "Quantity" },
            { value: "kg", label: "Kg" },
          ]}
          value={metric}
          onChange={(value) => setMetric(value as Metric)}
        />
      </div>
      {loading ? (
        <div className="kf-feed-trend-skeleton" role="status" aria-label="Loading feed trend" />
      ) : (
        <>
          <div className="kf-feed-trend-desktop-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid stroke="var(--kf-chart-grid)" strokeDasharray="3 3" />
                <XAxis dataKey="date" tick={<WeekdayTick today={today} />} />
                <YAxis
                  yAxisId="left"
                  domain={[0, axisTop]}
                  ticks={ticks}
                  allowDecimals={false}
                  tick={metric === "cost" ? false : { fontSize: 12 }}
                  axisLine={metric === "cost" ? false : undefined}
                  width={metric === "cost" ? 0 : undefined}
                />
                <YAxis yAxisId="right" orientation="right" domain={[0, costAxisTop]} ticks={costTicks} allowDecimals={false} tick={{ fontSize: 12 }} />
                <ReferenceLine yAxisId="left" y={averages.concentrates} stroke="var(--kf-green-600)" strokeDasharray="5 5" />
                <ReferenceLine yAxisId="left" y={averages.fodder} stroke="var(--kf-amber)" strokeDasharray="5 5" />
                <ReferenceLine yAxisId="left" y={averages.commercial} stroke="var(--kf-blue)" strokeDasharray="5 5" />
                <ReferenceLine yAxisId="right" y={averages.cost} stroke="var(--kf-red)" strokeDasharray="5 5" />
                <Tooltip content={<FeedTooltip />} />
                <Bar yAxisId="left" dataKey="concentrates" name={CATEGORY_LABELS.concentrates} stackId="feed" fill="var(--kf-green-600)" isAnimationActive={!reduceMotion} />
                <Bar yAxisId="left" dataKey="fodder" name={CATEGORY_LABELS.fodder} stackId="feed" fill="var(--kf-amber)" isAnimationActive={!reduceMotion} />
                <Bar yAxisId="left" dataKey="commercial" name={CATEGORY_LABELS.commercial} stackId="feed" fill="var(--kf-blue)" isAnimationActive={!reduceMotion} />
                <Line yAxisId="right" dataKey="cost" name="Cost (KES)" type="monotone" stroke="var(--kf-red)" strokeWidth={2} dot isAnimationActive={!reduceMotion} />
                <Scatter yAxisId="left" dataKey="metricTotal" name="Daily values" legendType="none" fill="var(--kf-muted-2)" isAnimationActive={!reduceMotion} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="kf-feed-trend-mobile-charts">
            <div className="kf-feed-trend-mobile-series">
              <strong>{metric === "cost" ? "Feed cost by category · KES" : metric === "kg" ? "Feed quantity · kg" : "Feed quantity · units"}</strong>
              <ResponsiveContainer width="100%" height={76}>
                <BarChart data={chartData} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke="var(--kf-chart-grid)" strokeDasharray="3 3" />
                  <XAxis dataKey="date" tick={<WeekdayTick today={today} />} />
                  <YAxis domain={[0, axisTop]} ticks={ticks} allowDecimals={false} tick={false} axisLine={false} width={0} />
                  <ReferenceLine y={averages.concentrates} stroke="var(--kf-green-600)" strokeDasharray="5 5" />
                  <ReferenceLine y={averages.fodder} stroke="var(--kf-amber)" strokeDasharray="5 5" />
                  <ReferenceLine y={averages.commercial} stroke="var(--kf-blue)" strokeDasharray="5 5" />
                  <Tooltip content={<FeedTooltip />} />
                  <Bar dataKey="concentrates" name={CATEGORY_LABELS.concentrates} stackId="mobile-feed" fill="var(--kf-green-600)" isAnimationActive={!reduceMotion} />
                  <Bar dataKey="fodder" name={CATEGORY_LABELS.fodder} stackId="mobile-feed" fill="var(--kf-amber)" isAnimationActive={!reduceMotion} />
                  <Bar dataKey="commercial" name={CATEGORY_LABELS.commercial} stackId="mobile-feed" fill="var(--kf-blue)" isAnimationActive={!reduceMotion} />
                  <Scatter dataKey="metricTotal" legendType="none" fill="var(--kf-muted-2)" isAnimationActive={!reduceMotion} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="kf-feed-trend-mobile-series">
              <strong>Feed cost · KES</strong>
              <ResponsiveContainer width="100%" height={76}>
                <LineChart data={chartData} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke="var(--kf-chart-grid)" strokeDasharray="3 3" />
                  <XAxis dataKey="date" tick={<WeekdayTick today={today} />} />
                  <YAxis domain={[0, costAxisTop]} ticks={costTicks} allowDecimals={false} tick={false} axisLine={false} width={0} />
                  <ReferenceLine y={averages.cost} stroke="var(--kf-red)" strokeDasharray="5 5" />
                  <Tooltip content={<FeedTooltip />} />
                  <Line dataKey="cost" name="Cost (KES)" type="monotone" stroke="var(--kf-red)" strokeWidth={2} dot isAnimationActive={!reduceMotion} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          {metric === "kg" && data.some((point) => point.kg === null) && (
            <p className="kf-feed-trend-note">Some feed has no configured kg conversion and is excluded from the kg chart. Use Cost for a complete view.</p>
          )}
          {data.every((point) => point.items.length === 0) && (
            <div className="kf-feed-trend-empty">
              <span>No records in the last 7 days</span>
              <Button variant="primary" onClick={onAddRecord}>Add record</Button>
            </div>
          )}
          <div className="kf-table-wrap kf-visually-hidden">
            <table>
              <caption>Feed records by day in the last seven days</caption>
              <thead><tr><th>Date</th><th>Feed items</th><th>Kg</th><th>Cost (KES)</th></tr></thead>
              <tbody>{data.map((point) => (
                <tr key={point.date}>
                  <th scope="row">{formatDisplayDate(point.date)}</th>
                  <td>{point.items.map((item) => `${item.feedType}: ${item.quantity} ${item.unit}`).join("; ") || "No feed recorded"}</td>
                  <td>{point.kg === null ? "Unknown" : point.kg.toFixed(1)}</td>
                  <td>{point.cost.toFixed(2)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function formatCurrencyValue(value: number): string {
  return `KES ${value.toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;
}
