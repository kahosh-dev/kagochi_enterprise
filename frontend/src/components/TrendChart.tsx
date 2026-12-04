import { useCallback, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { Download } from "lucide-react";
import { Button } from "./ui";
import { formatDisplayDate } from "../utils/datePeriod";
import "./TrendChart.css";

export interface ProductionTrendDay {
  date: string;
  eggTrays: number;
  eggPieces: number;
  milkLitres: number;
}

interface TrendChartProps {
  data: ProductionTrendDay[];
  endDate: string;
  today: string;
  traySize: number;
  loading?: boolean;
  onRecordProduction: () => void;
}

function useChartWidth() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const subscribe = useCallback((onStoreChange: () => void) => {
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === "undefined") return () => {};
    const observer = new ResizeObserver(onStoreChange);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const measuredWidth = useSyncExternalStore(
    subscribe,
    () => Math.round(containerRef.current?.clientWidth ?? 0),
    () => 0,
  );
  return { containerRef, width: Math.max(260, Math.min(900, measuredWidth || 720)) };
}

function weekdayInitial(date: string): string {
  return new Intl.DateTimeFormat("en", {
    weekday: "narrow",
    timeZone: "Africa/Nairobi",
  }).format(new Date(`${date}T12:00:00Z`));
}

function roundedTopBarPath(x: number, y: number, width: number, baseline: number, radius: number): string {
  const height = baseline - y;
  if (height <= radius) return `M ${x} ${baseline} V ${y} H ${x + width} V ${baseline} Z`;
  return `M ${x} ${baseline} V ${y + radius} Q ${x} ${y} ${x + radius} ${y} H ${x + width - radius} Q ${x + width} ${y} ${x + width} ${y + radius} V ${baseline} Z`;
}

function downloadCsv(data: ProductionTrendDay[]) {
  const rows = [
    ["date", "trays", "pieces", "litres"],
    ...data.map((day) => [
      day.date,
      day.eggTrays.toString(),
      day.eggPieces.toString(),
      day.milkLitres.toString(),
    ]),
  ];
  const csv = rows.map((row) => row.map((field) => `"${field.replaceAll('"', '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `production-trend-${data[data.length - 1]?.date ?? "last-7-days"}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function TrendChart({
  data,
  endDate,
  today,
  traySize,
  loading = false,
  onRecordProduction,
}: TrendChartProps) {
  const { containerRef, width } = useChartWidth();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const tooltipId = useId();
  const hasProduction = data.some((day) => day.eggTrays !== 0 || day.eggPieces !== 0 || day.milkLitres !== 0);
  const activeDay = activeIndex === null ? null : data[activeIndex] ?? null;
  const latestDay = data.find((day) => day.date === endDate);
  const latestEggTrays = latestDay ? latestDay.eggTrays + latestDay.eggPieces / traySize : 0;
  const averageEggTrays = data.reduce((sum, day) => sum + day.eggTrays + day.eggPieces / traySize, 0) / 7;
  const averageMilk = data.reduce((sum, day) => sum + day.milkLitres, 0) / 7;
  const latestLabel = endDate === today ? "today" : formatDisplayDate(endDate);
  const chartSummary = `Eggs: ${latestEggTrays.toFixed(1)} trays ${latestLabel}, average ${averageEggTrays.toFixed(1)} trays per day. Milk: ${(latestDay?.milkLitres ?? 0).toFixed(1)} litres ${latestLabel}, average ${averageMilk.toFixed(1)} litres per day.`;

  const selectDay = (index: number) => setActiveIndex(index);
  const clearDay = () => setActiveIndex(null);
  const activateWithKeyboard = (event: KeyboardEvent<SVGGElement>, index: number) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectDay(index);
    }
    if (event.key === "Escape") clearDay();
  };

  const points = useMemo(() => {
    const left = 44;
    const right = 42;
    const top = 26;
    const bottom = 38;
    const plotWidth = width - left - right;
    const plotHeight = 220 - top - bottom;
    const maxEgg = Math.max(1, ...data.map((day) => day.eggTrays + day.eggPieces / traySize));
    const maxMilk = Math.max(1, ...data.map((day) => day.milkLitres));
    const eggAverage = averageEggTrays;
    const milkAverage = averageMilk;
    return {
      left,
      right,
      top,
      bottom,
      baseline: top + plotHeight,
      plotHeight,
      maxEgg,
      maxMilk,
      eggAverageY: top + plotHeight - (eggAverage / maxEgg) * plotHeight,
      milkAverageY: top + plotHeight - (milkAverage / maxMilk) * plotHeight,
      days: data.map((day, index) => {
        const slot = plotWidth / Math.max(1, data.length);
        const eggValue = day.eggTrays + day.eggPieces / traySize;
        return {
          ...day,
          index,
          x: left + slot * (index + 0.5),
          eggValue,
          eggY: top + plotHeight - (eggValue / maxEgg) * plotHeight,
          milkY: top + plotHeight - (day.milkLitres / maxMilk) * plotHeight,
          barWidth: Math.min(40, slot * 0.54),
        };
      }),
    };
  }, [averageEggTrays, averageMilk, data, traySize, width]);

  const mobilePoints = useMemo(() => {
    const left = 36;
    const right = 36;
    const top = 10;
    const bottom = 13;
    const plotWidth = width - left - right;
    const plotHeight = 76 - top - bottom;
    const maxEgg = Math.max(1, ...data.map((day) => day.eggTrays + day.eggPieces / traySize));
    const maxMilk = Math.max(1, ...data.map((day) => day.milkLitres));
    return {
      left,
      right,
      top,
      baseline: top + plotHeight,
      plotHeight,
      maxEgg,
      maxMilk,
      eggAverageY: top + plotHeight - (averageEggTrays / maxEgg) * plotHeight,
      milkAverageY: top + plotHeight - (averageMilk / maxMilk) * plotHeight,
      days: data.map((day, index) => {
        const slot = plotWidth / Math.max(1, data.length);
        const eggValue = day.eggTrays + day.eggPieces / traySize;
        return {
          ...day,
          index,
          x: left + slot * (index + 0.5),
          eggValue,
          eggY: top + plotHeight - (eggValue / maxEgg) * plotHeight,
          milkY: top + plotHeight - (day.milkLitres / maxMilk) * plotHeight,
          barWidth: Math.min(34, slot * 0.52),
        };
      }),
    };
  }, [averageEggTrays, averageMilk, data, traySize, width]);

  const tooltipPosition = activeDay && data.length
    ? `${Math.min(78, Math.max(22, ((activeIndex ?? 0) + 0.5) / data.length * 100))}%`
    : "50%";

  return (
    <section className="kf-panel kf-production-trend" aria-label={chartSummary}>
      <header className="kf-production-trend-header">
        <div>
          <h2 className="kf-panel-title">Last 7 days</h2>
          <p className="kf-panel-subtitle">{formatDisplayDate(data[0]?.date ?? endDate, false)} – {formatDisplayDate(endDate, false)}</p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          icon={<Download size={16} />}
          aria-label="Download the 7-day production table as CSV"
          onClick={() => downloadCsv(data)}
          disabled={loading || data.length === 0}
        >
          Download CSV
        </Button>
      </header>
      <div className="kf-production-trend-body">
        {loading ? (
          <div className="kf-production-trend-skeleton" aria-label="Loading production trend" role="status" />
        ) : (
          <>
            <div className="kf-production-trend-chart" ref={containerRef} onPointerLeave={clearDay}>
              {activeDay && (
                <div id={tooltipId} className="kf-production-trend-tooltip" role="tooltip" style={{ left: tooltipPosition }}>
                  <strong>{formatDisplayDate(activeDay.date)}</strong>
                  <span>{activeDay.eggTrays.toFixed(1)} trays · {activeDay.eggPieces.toLocaleString()} pieces</span>
                  <span>{activeDay.milkLitres.toFixed(1)} L milk</span>
                </div>
              )}
              <div className="kf-production-trend-desktop">
                <svg viewBox={`0 0 ${width} 220`} width="100%" height="220" role="group" aria-label={chartSummary}>
                  {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
                    const y = points.top + points.plotHeight * (1 - fraction);
                    return (
                      <g key={fraction}>
                        <line x1={points.left} y1={y} x2={width - points.right} y2={y} className="kf-trend-grid-line" />
                        <text x={points.left - 7} y={y + 4} textAnchor="end" className="kf-trend-axis-label">
                          {(points.maxEgg * fraction).toFixed(fraction === 0 ? 0 : 1)}
                        </text>
                        <text x={width - points.right + 7} y={y + 4} textAnchor="start" className="kf-trend-axis-label">
                          {(points.maxMilk * fraction).toFixed(fraction === 0 ? 0 : 1)}
                        </text>
                      </g>
                    );
                  })}
                  <line x1={points.left} y1={points.eggAverageY} x2={width - points.right} y2={points.eggAverageY} className="kf-trend-average-eggs" />
                  <line x1={points.left} y1={points.milkAverageY} x2={width - points.right} y2={points.milkAverageY} className="kf-trend-average-milk" />
                  {points.days.map((day) => {
                    const x = day.x - day.barWidth / 2;
                    const y = Math.min(points.baseline - 2, day.eggY);
                    const selected = day.date === today;
                    return (
                      <g
                        key={day.date}
                        tabIndex={0}
                        role="button"
                        aria-label={`${formatDisplayDate(day.date)}: ${day.eggValue.toFixed(1)} trays, ${day.eggPieces} pieces, ${day.milkLitres.toFixed(1)} litres`}
                        aria-describedby={activeIndex === day.index ? tooltipId : undefined}
                        onPointerEnter={() => selectDay(day.index)}
                        onFocus={() => selectDay(day.index)}
                        onClick={() => selectDay(day.index)}
                        onKeyDown={(event) => activateWithKeyboard(event, day.index)}
                      >
                        <rect
                          x={day.x - (width - points.left - points.right) / data.length / 2}
                          y={points.top}
                          width={(width - points.left - points.right) / data.length}
                          height={points.baseline - points.top}
                          className="kf-trend-hit-area"
                        />
                        {day.eggValue > 0 ? (
                          <path
                            d={roundedTopBarPath(x, y, day.barWidth, points.baseline, 5)}
                            className={selected ? "kf-trend-egg-bar kf-trend-egg-bar--today" : "kf-trend-egg-bar"}
                          />
                        ) : (
                          <circle cx={day.x} cy={points.baseline - 1} r="3" className="kf-trend-zero-marker" />
                        )}
                        <text x={day.x} y="207" textAnchor="middle" className={selected ? "kf-trend-day-label is-today" : "kf-trend-day-label"}>
                          {weekdayInitial(day.date)}
                        </text>
                      </g>
                    );
                  })}
                  <polyline
                    points={points.days.map((day) => `${day.x},${day.milkY}`).join(" ")}
                    className="kf-trend-milk-line"
                  />
                  {points.days.map((day) => (
                    <circle key={`milk-${day.date}`} cx={day.x} cy={day.milkY} r="3.5" className={day.milkLitres === 0 ? "kf-trend-milk-zero" : "kf-trend-milk-dot"} />
                  ))}
                </svg>
              </div>
              <div className="kf-production-trend-mobile">
                <div className="kf-trend-mobile-series">
                  <strong>Eggs · trays</strong>
                  <svg viewBox={`0 0 ${width} 76`} width="100%" height="76" role="group" aria-label={`Eggs: ${latestEggTrays.toFixed(1)} trays ${latestLabel}, average ${averageEggTrays.toFixed(1)} trays per day`}>
                    {[0, 0.5, 1].map((fraction) => {
                      const y = mobilePoints.top + mobilePoints.plotHeight * (1 - fraction);
                      return <line key={fraction} x1={mobilePoints.left} y1={y} x2={width - mobilePoints.right} y2={y} className="kf-trend-grid-line" />;
                    })}
                    <line x1={mobilePoints.left} y1={mobilePoints.eggAverageY} x2={width - mobilePoints.right} y2={mobilePoints.eggAverageY} className="kf-trend-average-eggs" />
                    {mobilePoints.days.map((day) => {
                      const x = day.x - day.barWidth / 2;
                      const y = Math.min(mobilePoints.baseline - 2, day.eggY);
                      return (
                        <g
                          key={day.date}
                          tabIndex={0}
                          role="button"
                          aria-label={`${formatDisplayDate(day.date)}: ${(day.eggTrays + day.eggPieces / traySize).toFixed(1)} trays, ${day.eggPieces} pieces`}
                          aria-describedby={activeIndex === day.index ? tooltipId : undefined}
                          onPointerEnter={() => selectDay(day.index)}
                          onFocus={() => selectDay(day.index)}
                          onClick={() => selectDay(day.index)}
                          onKeyDown={(event) => activateWithKeyboard(event, day.index)}
                        >
                          <rect
                            x={day.x - Math.max(40, (width - mobilePoints.left - mobilePoints.right) / data.length) / 2}
                            y={mobilePoints.top}
                            width={Math.max(40, (width - mobilePoints.left - mobilePoints.right) / data.length)}
                            height={mobilePoints.baseline - mobilePoints.top}
                            className="kf-trend-hit-area"
                          />
                          {day.eggValue > 0 ? (
                            <path
                              d={roundedTopBarPath(x, y, day.barWidth, mobilePoints.baseline, 5)}
                              className={day.date === today ? "kf-trend-egg-bar kf-trend-egg-bar--today" : "kf-trend-egg-bar"}
                            />
                          ) : (
                            <circle cx={day.x} cy={mobilePoints.baseline - 1} r="3" className="kf-trend-zero-marker" />
                          )}
                          <text x={day.x} y="72" textAnchor="middle" className={day.date === today ? "kf-trend-day-label is-today" : "kf-trend-day-label"}>
                            {weekdayInitial(day.date)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
                <div className="kf-trend-mobile-series">
                  <strong>Milk · litres</strong>
                  <svg viewBox={`0 0 ${width} 76`} width="100%" height="76" role="group" aria-label={`Milk: ${(latestDay?.milkLitres ?? 0).toFixed(1)} litres ${latestLabel}, average ${averageMilk.toFixed(1)} litres per day`}>
                    {[0, 0.5, 1].map((fraction) => {
                      const y = mobilePoints.top + mobilePoints.plotHeight * (1 - fraction);
                      return <line key={fraction} x1={mobilePoints.left} y1={y} x2={width - mobilePoints.right} y2={y} className="kf-trend-grid-line" />;
                    })}
                    <line x1={mobilePoints.left} y1={mobilePoints.milkAverageY} x2={width - mobilePoints.right} y2={mobilePoints.milkAverageY} className="kf-trend-average-milk" />
                    <polyline points={mobilePoints.days.map((day) => `${day.x},${day.milkY}`).join(" ")} className="kf-trend-milk-line" />
                    {mobilePoints.days.map((day) => (
                      <g
                        key={day.date}
                        tabIndex={0}
                        role="button"
                        aria-label={`${formatDisplayDate(day.date)}: ${day.milkLitres.toFixed(1)} litres`}
                        aria-describedby={activeIndex === day.index ? tooltipId : undefined}
                        onPointerEnter={() => selectDay(day.index)}
                        onFocus={() => selectDay(day.index)}
                        onClick={() => selectDay(day.index)}
                        onKeyDown={(event) => activateWithKeyboard(event, day.index)}
                      >
                        <rect
                          x={day.x - Math.max(40, (width - mobilePoints.left - mobilePoints.right) / data.length) / 2}
                          y={mobilePoints.top}
                          width={Math.max(40, (width - mobilePoints.left - mobilePoints.right) / data.length)}
                          height={mobilePoints.baseline - mobilePoints.top}
                          className="kf-trend-hit-area"
                        />
                        <circle cx={day.x} cy={day.milkY} r="4" className={day.milkLitres === 0 ? "kf-trend-milk-zero" : "kf-trend-milk-dot"} />
                        <text x={day.x} y="72" textAnchor="middle" className={day.date === today ? "kf-trend-day-label is-today" : "kf-trend-day-label"}>
                          {weekdayInitial(day.date)}
                        </text>
                      </g>
                    ))}
                  </svg>
                </div>
              </div>
            </div>
            {!hasProduction && (
              <div className="kf-production-trend-empty">
                <p>No production recorded in the last 7 days</p>
                <Button variant="primary" onClick={onRecordProduction}>Record production</Button>
              </div>
            )}
            <div className="kf-production-trend-legend" aria-hidden="true">
              <span><i className="kf-trend-legend-eggs" /> Eggs · {averageEggTrays.toFixed(1)} trays/day average</span>
              <span><i className="kf-trend-legend-milk" /> Milk · {averageMilk.toFixed(1)} L/day average</span>
            </div>
            <div className="kf-table-wrap kf-visually-hidden kf-production-trend-table">
              <table>
                <caption>Production recorded each day in the last 7 days</caption>
                <thead><tr><th>Date</th><th>Egg trays</th><th>Egg pieces</th><th>Milk litres</th></tr></thead>
                <tbody>
                  {data.map((day) => (
                    <tr key={day.date}>
                      <th scope="row">{formatDisplayDate(day.date)}</th>
                      <td>{day.eggTrays}</td>
                      <td>{day.eggPieces}</td>
                      <td>{day.milkLitres}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
