import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Beef,
  Bird,
  BrainCircuit,
  ChartNoAxesCombined,
  ChevronRight,
  Egg,
  PlusCircle,
  Syringe,
  TrendingDown,
  Users,
  Wallet,
  Wheat,
} from "lucide-react";
import { loadFarmSummary, loadFeeding, loadFeedTypes, loadProduction } from "../services/storage";
import type { FarmSummaryData, FeedingRecord, FeedType, ProductionRecord } from "../types/farm";
import TrendChart, { type ProductionTrendDay } from "../components/TrendChart";
import DailyRecordModal from "../components/DailyRecordModal";
import {
  Badge,
  Button,
  EmptyState,
  InlineMeta,
  Notice,
  PageHeader,
  Panel,
  StatCard,
} from "../components/ui";
import { formatCurrency, formatNumber, percent } from "../utils/format";
import DatePeriodFilter from "../components/DatePeriodFilter";
import { usePeriod } from "../context/PeriodContext";
import { addDaysToDateStr, getLast7Days, getNairobiDateString } from "../utils/datePeriod";
import { EGGS_PER_TRAY } from "../utils/production";
import { summarizeFeedingKg } from "../utils/feedMetrics";
import { isRecordInDateRange } from "../utils/datePeriod";

interface HomeViewProps {
  poultryCount: number;
  livestockCount: number;
  productionCount: number;
  expenseTotal: number;
  totalPoultryBirds?: number;
  totalLivestockActive?: number;
  onNavigate: (view: string) => void;
}

const QUICK_ACTIONS = [
  { view: "poultry", label: "Poultry", hint: "Chicks, broilers & layers", image: "/images/farm/chicken.webp", icon: Bird },
  { view: "livestock", label: "Cattle", hint: "Calves, heifers & dairy cows", image: "/images/farm/cow.webp", icon: Beef },
  { view: "production", label: "Production", hint: "Eggs collected & milk produced", image: "/images/farm/eggs.webp", icon: Egg },
  { view: "feeding", label: "Feeding", hint: "Feed given to animals", image: "/images/farm/animal-feed.webp", icon: Wheat },
  { view: "expenses", label: "Income & expenses", hint: "Money in and out", image: "/images/farm/farm-income.webp", icon: Wallet },
  { view: "performance", label: "Profit & loss", hint: "How much you are making", image: "/images/farm/operating-loss.webp", icon: ChartNoAxesCombined },
  { view: "survivors", label: "Survivors", hint: "How many animals are alive", image: "/images/farm/chicken.webp", icon: Users },
  { view: "mortality", label: "Mortality", hint: "Animal deaths & losses", image: "/images/farm/operating-loss.webp", icon: TrendingDown },
  { view: "vaccinations", label: "Vaccinations", hint: "Vaccine schedules & records", image: "/images/farm/vaccination.webp", icon: Syringe },
];

function timeOfDayGreeting(): "morning" | "afternoon" | "evening" {
  const hour = new Date().getHours();
  if (hour >= 5 && hour <= 11) return "morning";
  if (hour >= 12 && hour <= 17) return "afternoon";
  return "evening";
}

function compareTrend(
  current: number,
  previous: number,
  label: string,
  positiveIsGood = true,
) {
  if (previous === 0) {
    if (current === 0) return undefined;
    return {
      value: `New vs ${label}`,
      direction: "up" as const,
      good: positiveIsGood,
    };
  }
  const change = Math.round(((current - previous) / previous) * 100);
  const direction: "up" | "down" | "flat" = change > 0 ? "up" : change < 0 ? "down" : "flat";
  return {
    value: `${Math.abs(change)}% vs ${label}`,
    direction,
    good: direction === "flat" || (positiveIsGood ? direction === "up" : direction === "down"),
  };
}

function comparePeriodChange(changePercent: number | null | undefined, positiveIsGood = true) {
  if (changePercent == null) return undefined;
  const direction: "up" | "down" | "flat" = changePercent > 0 ? "up" : changePercent < 0 ? "down" : "flat";
  return {
    value: `${Math.abs(Math.round(changePercent))}% vs previous period`,
    direction,
    good: direction === "flat" || (positiveIsGood ? direction === "up" : direction === "down"),
  };
}

export default function HomeView({
  poultryCount,
  totalPoultryBirds = 0,
  totalLivestockActive = 0,
  onNavigate,
}: HomeViewProps) {
  const {
    mode: periodMode,
    offset: periodOffset,
    customFrom,
    customTo,
    periodInfo,
    setMode: setPeriodMode,
    setOffset: setPeriodOffset,
    setCustomRange,
    resetPeriod,
  } = usePeriod();

  const [snapshotDate] = useState(() => new Date());
  const [summary, setSummary] = useState<FarmSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [productionRecords, setProductionRecords] = useState<ProductionRecord[]>([]);
  const [feedingRecords, setFeedingRecords] = useState<FeedingRecord[]>([]);
  const [feedTypes, setFeedTypes] = useState<FeedType[]>([]);
  const [trendLoading, setTrendLoading] = useState(true);

  const filterParams = useMemo(() => {
    return { from: periodInfo.from, to: periodInfo.to };
  }, [periodInfo.from, periodInfo.to]);

  useEffect(() => {
    let active = true;
    async function fetchSummary() {
      try {
        setLoading(true);
        setTrendLoading(true);
        setError("");
        const [data, production, feeding, types] = await Promise.all([
          loadFarmSummary(filterParams), loadProduction(), loadFeeding(), loadFeedTypes(),
        ]);
        if (active) {
          setSummary(data);
          setProductionRecords(production);
          setFeedingRecords(feeding);
          setFeedTypes(types);
        }
      } catch (err) {
        console.error("Failed to load farm summary:", err);
        if (active) setError(err instanceof Error ? err.message : "Could not load the farm overview.");
      } finally {
        if (active) {
          setLoading(false);
          setTrendLoading(false);
        }
      }
    }
    fetchSummary();
    return () => {
      active = false;
    };
  }, [filterParams]);

  async function refreshSummary() {
    try {
      const [data, production, feeding, types] = await Promise.all([
        loadFarmSummary(filterParams), loadProduction(), loadFeeding(), loadFeedTypes(),
      ]);
      setSummary(data);
      setProductionRecords(production);
      setFeedingRecords(feeding);
      setFeedTypes(types);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh the farm overview.");
    }
  }

  const productionTrend = useMemo<ProductionTrendDay[]>(() => {
    const days = new Map<string, ProductionTrendDay>(
      getLast7Days(periodInfo.to).map((date): [string, ProductionTrendDay] => [
        date,
        { date, eggTrays: 0, eggPieces: 0, milkLitres: 0 },
      ]),
    );
    for (const record of productionRecords) {
      const day = days.get(record.date.slice(0, 10));
      if (!day) continue;
      if (record.type === "milk" || record.unit === "litres") day.milkLitres += Number(record.quantity) || 0;
      else if (record.type === "eggs") {
        if (record.unit === "trays") day.eggTrays += Number(record.quantity) || 0;
        else day.eggPieces += Number(record.quantity) || 0;
      }
    }
    return Array.from(days.values());
  }, [productionRecords, periodInfo.to]);

  const trendEggTotal = productionTrend.reduce((sum, day) => sum + day.eggTrays + day.eggPieces / EGGS_PER_TRAY, 0);
  const trendMilkTotal = productionTrend.reduce((sum, day) => sum + day.milkLitres, 0);
  const trendEndEggs = productionTrend.find((day) => day.date === periodInfo.to);
  const trendYesterdayEggs = productionTrend.find((day) => day.date === addDaysToDateStr(periodInfo.to, -1));
  const endEggs = (trendEndEggs?.eggTrays ?? 0) + (trendEndEggs?.eggPieces ?? 0) / EGGS_PER_TRAY;
  const yesterdayEggs = (trendYesterdayEggs?.eggTrays ?? 0) + (trendYesterdayEggs?.eggPieces ?? 0) / EGGS_PER_TRAY;
  const trendEndMilk = productionTrend.find((day) => day.date === periodInfo.to)?.milkLitres ?? 0;
  const trendYesterdayMilk = productionTrend.find((day) => day.date === addDaysToDateStr(periodInfo.to, -1))?.milkLitres ?? 0;
  const eggKpiTrend = compareTrend(endEggs, yesterdayEggs, "previous day");
  const milkKpiTrend = compareTrend(trendEndMilk, trendYesterdayMilk, "previous day");
  const eggDeltaBadge = endEggs === 0 && yesterdayEggs === 0
    ? "— vs yesterday"
    : yesterdayEggs === 0
      ? "New vs yesterday"
      : `${endEggs >= yesterdayEggs ? "▲" : "▼"} ${Math.round(Math.abs((endEggs - yesterdayEggs) / yesterdayEggs) * 100)}% vs yesterday`;

  const totalBirds = summary?.population.poultry.currentBirds ?? poultryCount;
  const totalChicks = summary?.population.poultry.chickBirds ?? 0;
  const totalLayers = summary?.population.poultry.layerBirds ?? 0;
  const totalBroilers = summary?.population.poultry.broilerBirds ?? 0;
  const birdLosses = summary?.population.poultry.totalLosses ?? 0;
  const lossPercent = summary?.population.poultry.lossPercent ?? null;

  const totalCattle = summary?.population.livestock.animalCount ?? totalLivestockActive;
  const totalCalves = summary?.population.livestock.calvesCount ?? 0;
  const totalHeifers = summary?.population.livestock.heifersCount ?? 0;
  const totalCows = summary?.population.livestock.cowsCount ?? 0;
  const totalBulls = summary?.population.livestock.bullsCount ?? 0;

  const totalIncome = summary?.financial.totalIncome ?? 0;
  const totalExpenses = summary?.financial.totalExpenses ?? 0;
  const profitOrLoss = summary?.financial.operatingProfitOrLoss ?? 0;
  const isProfitable = profitOrLoss >= 0;
  const netMargin = summary?.financial.netMarginPercent ?? null;

  const eggLines = summary?.production.lines.filter((line) => line.type === "eggs") ?? [];
  const eggsTotal = eggLines.reduce((sum, line) => sum + line.total, 0);
  const milkLines = summary?.production.lines.filter((line) => line.type === "milk") ?? [];
  const milkTotal = milkLines.reduce((sum, line) => sum + line.total, 0);

  const feedTotals = summary?.feeding.totalsByUnit ?? [];
  const currentFeedRecords = feedingRecords.filter((record) =>
    isRecordInDateRange(record.date, periodInfo.from, periodInfo.to),
  );
  const feedKgSummary = summarizeFeedingKg(currentFeedRecords, feedTypes);
  const feedKg = feedKgSummary.totalKg ?? 0;
  const feedBags = feedTotals.find((unit) => unit.unit === "bags")?.total ?? 0;

  const dueTodayVac = summary?.vaccinations.dueTodayCount ?? 0;
  const upcomingVac = summary?.vaccinations.upcoming7DaysCount ?? 0;
  const overdueVac = summary?.vaccinations.overdueCount ?? 0;

  const activeWarnings = summary?.rules.filter((rule) => rule.severity === "warning") ?? [];
  const lifeStageAlerts =
    summary?.rules.filter(
      (rule) =>
        rule.id === "calves-old-enough" ||
        rule.id.includes("old-enough") ||
        (rule.severity === "info" && rule.finding.toLowerCase().includes("old enough"))
    ) ?? [];
  const transitionAlerts = summary?.population.livestock.transitionAlerts ?? [];

  const poultryHintParts = [
    totalChicks > 0 ? `${formatNumber(totalChicks)} chicks` : "",
    totalLayers > 0 ? `${formatNumber(totalLayers)} layers` : "",
    totalBroilers > 0 ? `${formatNumber(totalBroilers)} broilers` : "",
  ].filter(Boolean);

  const cattleHintParts = [
    totalCows > 0 ? `${formatNumber(totalCows)} cows` : "",
    totalHeifers > 0 ? `${formatNumber(totalHeifers)} heifers` : "",
    totalCalves > 0 ? `${formatNumber(totalCalves)} calves` : "",
    totalBulls > 0 ? `${formatNumber(totalBulls)} bulls` : "",
  ].filter(Boolean);

  const hasAnyPopulation = totalBirds > 0 || totalCattle > 0 || totalPoultryBirds > 0 || totalLivestockActive > 0;
  const hasAnyFinance = totalIncome > 0 || totalExpenses > 0;

  const feedDisplay =
    feedKgSummary.totalKg === null
      ? "— kg (conversion needed)"
      : feedKg > 0
      ? `${formatNumber(feedKg)} kg${feedKgSummary.estimated ? " (estimated)" : ""}`
      : feedBags > 0
        ? `${formatNumber(feedBags)} bags`
        : "No feed logged";

  return (
    <main className="kf-page">
      <div className="kf-welcome-banner">
        <div className="kf-welcome-copy">
          <p className="kf-eyebrow">Good {timeOfDayGreeting()}!</p>
          <h2>Welcome back to Kagochi Farm</h2>
          <p className="kf-welcome-date">{new Intl.DateTimeFormat("en-KE", { dateStyle: "full", timeZone: "Africa/Nairobi" }).format(snapshotDate)}</p>
        </div>
        <div className="kf-welcome-stats" aria-label="Farm snapshot">
          <div><span>Animals alive</span><strong>{formatNumber(totalBirds + totalCattle)}</strong></div>
          <div><span>{periodInfo.from === getNairobiDateString(snapshotDate) && periodInfo.to === periodInfo.from ? "Eggs today" : "Eggs · selected period"}</span><strong>{loading || !summary ? "—" : formatNumber(eggsTotal)}</strong></div>
          <div><span>{periodInfo.from === getNairobiDateString(snapshotDate) && periodInfo.to === periodInfo.from ? "Milk today" : "Milk · selected period"}</span><strong>{loading || !summary ? "—" : `${formatNumber(milkTotal)} L`}</strong></div>
        </div>
      </div>
      <PageHeader
        eyebrow="Farm overview"
        title="My Farm"
        description="Here is what is happening on your farm today."
        actions={
          <>
            <Button variant="ghost" icon={<BrainCircuit size={16} />} onClick={() => onNavigate("advisor")}>
              Ask for advice
            </Button>
            <Button icon={<PlusCircle size={16} />} onClick={() => setModalOpen(true)}>
              Add a record
            </Button>
          </>
        }
      />

      <div className="kf-stack">
        <DatePeriodFilter
          mode={periodMode}
          offset={periodOffset}
          customFrom={customFrom}
          customTo={customTo}
          periodInfo={periodInfo}
          onModeChange={setPeriodMode}
          onOffsetChange={setPeriodOffset}
          onCustomRangeChange={setCustomRange}
          onReset={resetPeriod}
          title="Dashboard Reporting Period"
        />

        {error && <Notice tone="warning">{error}</Notice>}

        {(lifeStageAlerts.length > 0 || transitionAlerts.length > 0) && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {lifeStageAlerts.map((alert) => (
              <Notice key={alert.id} tone="info">
                <strong>Growth stage alert:</strong> {alert.finding} {alert.recommendation}
              </Notice>
            ))}
            {lifeStageAlerts.length === 0 &&
              transitionAlerts.map((msg, idx) => (
                <Notice key={idx} tone="info">
                  <strong>Growth stage alert:</strong> {msg}. Review the cattle herd inventory to transition them.
                </Notice>
              ))}
          </div>
        )}

        {activeWarnings.length > 0 && (
          <Panel
            title={`Farm attention alerts (${activeWarnings.length})`}
            subtitle="Rule-based observations from the records currently stored for this farm."
            actions={<Badge tone="amber" dot>Needs review</Badge>}
          >
            <div className="kf-warning-list">
              {activeWarnings.map((warning) => (
                <div key={warning.id} className="kf-warning-item">
                  <strong>{warning.finding}</strong>
                  <span>{warning.recommendation}</span>
                </div>
              ))}
            </div>
          </Panel>
        )}

        {/* Enterprise Farm Sectors Showcase with Real Photography */}
        <section aria-label="Farm enterprise sectors">
          <div className="kf-sector-grid">
            {/* Sector 1: Poultry */}
            <div
              className="kf-sector-card"
              onClick={() => onNavigate("poultry")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && onNavigate("poultry")}
            >
              <div className="kf-sector-media">
                <img
                  src="/images/card-poultry.jpg"
                  alt="Poultry flock"
                  className="kf-sector-img"
                  loading="lazy"
                />
                <div className="kf-sector-media-overlay">
                  <span className="kf-sector-badge">
                    <Bird size={13} strokeWidth={2} />
                    {totalBirds > 0 ? `${formatNumber(totalBirds)} birds` : "Poultry active"}
                  </span>
                </div>
              </div>
              <div className="kf-sector-body">
                <div className="kf-sector-header">
                  <h3 className="kf-sector-title">
                    <span className="kf-sector-icon"><Bird size={16} /></span>
                    Poultry Operations
                  </h3>
                  <ChevronRight size={15} className="kf-muted" />
                </div>
                <p className="kf-sector-desc">
                  Chicks, broilers, layers & kienyeji flocks with daily mortality tracking.
                </p>
                <div className="kf-sector-footer">
                  <span>Manage flock</span>
                  <ArrowRight size={13} />
                </div>
              </div>
            </div>

            {/* Sector 2: Livestock / Cattle */}
            <div
              className="kf-sector-card"
              onClick={() => onNavigate("livestock")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && onNavigate("livestock")}
            >
              <div className="kf-sector-media">
                <img
                  src="/images/card-livestock.jpg"
                  alt="Dairy cattle in pasture"
                  className="kf-sector-img"
                  loading="lazy"
                />
                <div className="kf-sector-media-overlay">
                  <span className="kf-sector-badge">
                    <Beef size={13} strokeWidth={2} />
                    {totalCattle > 0 ? `${formatNumber(totalCattle)} head` : "Cattle active"}
                  </span>
                </div>
              </div>
              <div className="kf-sector-body">
                <div className="kf-sector-header">
                  <h3 className="kf-sector-title">
                    <span className="kf-sector-icon"><Beef size={16} /></span>
                    Livestock & Cattle
                  </h3>
                  <ChevronRight size={15} className="kf-muted" />
                </div>
                <p className="kf-sector-desc">
                  Calves, heifers, dairy cows & breeding bulls with pedigree tags.
                </p>
                <div className="kf-sector-footer">
                  <span>Manage herd</span>
                  <ArrowRight size={13} />
                </div>
              </div>
            </div>

            {/* Sector 3: Production */}
            <div
              className="kf-sector-card"
              onClick={() => onNavigate("production")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && onNavigate("production")}
            >
              <div className="kf-sector-media">
                <img
                  src="/images/card-production.jpg"
                  alt="Farm fresh eggs"
                  className="kf-sector-img"
                  loading="lazy"
                />
                <div className="kf-sector-media-overlay">
                  <span className="kf-sector-badge">
                    <Egg size={13} strokeWidth={2} />
                    {eggsTotal > 0 || milkTotal > 0
                      ? `${formatNumber(eggsTotal)} eggs · ${formatNumber(milkTotal)}L`
                      : "Daily yield"}
                  </span>
                </div>
              </div>
              <div className="kf-sector-body">
                <div className="kf-sector-header">
                  <h3 className="kf-sector-title">
                    <span className="kf-sector-icon"><Egg size={16} /></span>
                    Daily Production
                  </h3>
                  <ChevronRight size={15} className="kf-muted" />
                </div>
                <p className="kf-sector-desc">
                  Egg collection counts, morning/evening milk yields & destination records.
                </p>
                <div className="kf-sector-footer">
                  <span>Log yields</span>
                  <ArrowRight size={13} />
                </div>
              </div>
            </div>

            {/* Sector 4: Feeding & Crops */}
            <div
              className="kf-sector-card"
              onClick={() => onNavigate("feeding")}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && onNavigate("feeding")}
            >
              <div className="kf-sector-media">
                <img
                  src="/images/card-feeding.jpg"
                  alt="Agricultural crops and feed"
                  className="kf-sector-img"
                  loading="lazy"
                />
                <div className="kf-sector-media-overlay">
                  <span className="kf-sector-badge">
                    <Wheat size={13} strokeWidth={2} />
                    {feedDisplay}
                  </span>
                </div>
              </div>
              <div className="kf-sector-body">
                <div className="kf-sector-header">
                  <h3 className="kf-sector-title">
                    <span className="kf-sector-icon"><Wheat size={16} /></span>
                    Feed & Nutrition
                  </h3>
                  <ChevronRight size={15} className="kf-muted" />
                </div>
                <p className="kf-sector-desc">
                  Rations for chicks, growers, layers and cattle with feed expense tracking.
                </p>
                <div className="kf-sector-footer">
                  <span>Review feeding</span>
                  <ArrowRight size={13} />
                </div>
              </div>
            </div>
          </div>
        </section>

        {!loading && summary && !hasAnyPopulation && (
          <Panel title="Start with your first records" subtitle="Your farm overview will fill in as soon as you add animals and activity.">
            <EmptyState
              icon={<Bird size={26} />}
              title="No poultry or cattle recorded yet"
              description="Add a poultry batch or cattle record, then log production, feeding and sales to see live figures here."
              action={
                <div className="kf-row">
                  <Button icon={<Bird size={15} />} onClick={() => onNavigate("poultry")}>
                    Add poultry
                  </Button>
                  <Button variant="ghost" icon={<Beef size={15} />} onClick={() => onNavigate("livestock")}>
                    Add cattle
                  </Button>
                </div>
              }
              compact
            />
          </Panel>
        )}

        <section className="kf-grid kf-grid--stats" aria-label="Animal population">
          <StatCard
            tone="forest"
            image="/images/farm/chicken.webp"
            imageAlt="Chickens"
            layout="image-right"
            label="Chickens"
            value={formatNumber(totalBirds)}
            hint={poultryHintParts.length > 0 ? poultryHintParts.join(" · ") : "No bird breakdown recorded"}
            onClick={() => onNavigate("poultry")}
          />
          <StatCard
            tone="amber"
            image="/images/farm/chick.webp"
            imageAlt="Chicks on farm"
            layout="image-right"
            label="Chicks on farm"
            value={formatNumber(totalChicks)}
            hint="Day-old to four weeks"
            onClick={() => onNavigate("poultry")}
          />
          <StatCard
            tone="blue"
            image="/images/farm/cow.webp"
            imageAlt="Cattle herd"
            layout="image-right"
            label="Cattle herd"
            value={formatNumber(totalCattle)}
            hint={cattleHintParts.length > 0 ? cattleHintParts.join(" · ") : "No cattle breakdown recorded"}
            onClick={() => onNavigate("livestock")}
          />
          <StatCard
            tone="plum"
            image="/images/farm/calf.webp"
            imageAlt="Calves & heifers"
            layout="image-right"
            label="Calves & heifers"
            value={formatNumber(totalCalves + totalHeifers)}
            hint={`${formatNumber(totalCalves)} calves · ${formatNumber(totalHeifers)} growing heifers`}
            onClick={() => onNavigate("livestock")}
          />
        </section>

        <div className="kf-grid kf-grid--main-side">
          <div className="kf-stack">
            <Panel
              title="Animals alive on the farm"
              subtitle="Counts updated each time you record additions, deaths, or sales."
              actions={
                <Button variant="soft" icon={<ArrowRight size={15} />} onClick={() => onNavigate("survivors")}>
                  See all records
                </Button>
              }
            >
              <div className="kf-grid kf-grid--2">
                <StatCard
                  tone="forest"
                  image="/images/farm/chicken.webp"
                  imageAlt="Birds surviving"
                  layout="image-right"
                  label="Chickens alive"
                  value={formatNumber(totalPoultryBirds || totalBirds)}
                  hint="Alive after additions, sales and deaths"
                  onClick={() => onNavigate("survivors")}
                />
                <StatCard
                  tone="plum"
                  image="/images/farm/cow.webp"
                  imageAlt="Livestock active"
                  layout="image-right"
                  label="Cattle alive"
                  value={formatNumber(totalLivestockActive || totalCattle)}
                  hint="Animals with survivors above zero"
                  onClick={() => onNavigate("survivors")}
                />
              </div>

              {birdLosses > 0 && (
                <div style={{ marginTop: 14 }}>
                  <div className="kf-split-bar" aria-hidden="true">
                    <span
                      style={{
                        width: `${Math.min(100, lossPercent ?? 0)}%`,
                        background: "var(--kf-red)",
                      }}
                    />
                    <span style={{ width: `${Math.max(0, 100 - (lossPercent ?? 0))}%`, background: "var(--kf-action)" }} />
                  </div>
                  <InlineMeta>
                    Recorded poultry losses: <strong>{formatNumber(birdLosses)}</strong> birds ({percent(lossPercent)} of starting
                    birds).
                  </InlineMeta>
                </div>
              )}
            </Panel>

            <Panel
              className="kf-home-production-trend"
              title="Production trend"
              subtitle="Last 7 days ending on the selected period date"
              actions={
                <Button variant="ghost" icon={<ChevronRight size={15} />} onClick={() => onNavigate("production")}>
                  View all
                </Button>
              }
            >
              <div className="kf-row" style={{ justifyContent: "flex-end", marginBottom: 8 }}>
                <Badge tone={endEggs === 0 && yesterdayEggs === 0 ? "slate" : endEggs >= yesterdayEggs ? "green" : "amber"}>
                  {eggDeltaBadge}
                </Badge>
              </div>
              <TrendChart
                data={productionTrend}
                endDate={periodInfo.to}
                today={getNairobiDateString(snapshotDate)}
                traySize={EGGS_PER_TRAY}
                loading={trendLoading}
                onRecordProduction={() => setModalOpen(true)}
              />
              <div className="kf-row" style={{ justifyContent: "space-between", marginTop: 8, fontSize: 12 }}>
                <span>7-day eggs: <strong>{formatNumber(trendEggTotal)} trays</strong></span>
                <span>7-day milk: <strong>{formatNumber(trendMilkTotal)} L</strong></span>
              </div>
            </Panel>
          </div>

          <Panel
            title="Profit & loss"
            subtitle={`Financial summary for ${periodInfo.label}`}
            actions={
              <Button variant="ghost" icon={<ChevronRight size={15} />} onClick={() => onNavigate("performance")}>
                Details
              </Button>
            }
          >
            <div className="kf-stack kf-stack--sm">
              <StatCard
                tone="green"
                image="/images/farm/farm-income.webp"
                imageAlt="Farm income"
                layout="image-right"
                label="Money earned"
                value={formatCurrency(totalIncome)}
                hint="Egg, milk, poultry and cattle sales"
                trend={comparePeriodChange(summary?.income.changePercent)}
                onClick={() => onNavigate("expenses")}
              />
              <StatCard
                tone="red"
                image="/images/farm/farm-expenses.webp"
                imageAlt="Operating expenses"
                layout="image-right"
                label="Money spent"
                value={formatCurrency(totalExpenses)}
                hint="Feed, labour, vaccines and maintenance"
                trend={comparePeriodChange(summary?.expenses.changePercent, false)}
                onClick={() => onNavigate("expenses")}
              />
              <StatCard
                tone={isProfitable ? "forest" : "red"}
                image={isProfitable ? "/images/farm/farm-income.webp" : "/images/farm/operating-loss.webp"}
                imageAlt={isProfitable ? "Operating profit" : "Operating loss"}
                layout="image-right"
                label={isProfitable ? "Profit this period" : "Loss this period"}
                value={isProfitable ? formatCurrency(profitOrLoss) : `-${formatCurrency(Math.abs(profitOrLoss))}`}
                hint={netMargin !== null ? `Net margin ${percent(netMargin)}` : "Income minus operating costs"}
                onClick={() => onNavigate("performance")}
              />
            </div>

            {!loading && summary && !hasAnyFinance && (
              <InlineMeta>No income or expenses have been recorded for this period yet.</InlineMeta>
            )}
          </Panel>
        </div>

        <section className="kf-grid kf-grid--stats" aria-label="Production and health">
          <StatCard
            tone="green"
            image="/images/farm/eggs.webp"
            imageAlt="Eggs produced"
            layout="image-right"
            label="Eggs collected"
            value={formatNumber(eggsTotal)}
            hint={`${eggLines.reduce((sum, line) => sum + line.recordCount, 0)} collection records`}
            trend={eggKpiTrend}
            sparkline={productionTrend.map((day) => day.eggTrays + day.eggPieces / EGGS_PER_TRAY)}
            onClick={() => onNavigate("production")}
          />
          <StatCard
            tone="blue"
            image="/images/farm/milk-can.webp"
            imageAlt="Milk produced"
            layout="image-right"
            label="Milk collected"
            value={`${formatNumber(milkTotal)} L`}
            hint={`${milkLines.reduce((sum, line) => sum + line.recordCount, 0)} milking records`}
            trend={milkKpiTrend}
            sparkline={productionTrend.map((day) => day.milkLitres)}
            onClick={() => onNavigate("production")}
          />
          <StatCard
            tone="amber"
            image="/images/farm/animal-feed.webp"
            imageAlt="Feed usage"
            layout="image-right"
            label="Feed given"
            value={feedDisplay}
            hint="Recorded across poultry and livestock"
            onClick={() => onNavigate("feeding")}
          />
          <StatCard
            tone={overdueVac > 0 ? "red" : dueTodayVac > 0 ? "amber" : "forest"}
            image="/images/farm/vaccination.webp"
            imageAlt="Vaccination status"
            layout="image-right"
            label="Vaccine reminder"
            value={overdueVac > 0 ? `${overdueVac} overdue` : dueTodayVac > 0 ? `${dueTodayVac} due today` : `${upcomingVac} upcoming`}
            hint={overdueVac > 0 ? "Immediate attention recommended" : "No overdue doses recorded"}
            onClick={() => onNavigate("vaccinations")}
          />
        </section>

        <Panel
          title="Go to..."
          subtitle="Pick what you want to do."
        >
          <div className="kf-record-list">
            {QUICK_ACTIONS.map((action) => {
              return (
                <button
                  key={action.view}
                  type="button"
                  className="kf-record"
                  onClick={() => onNavigate(action.view)}
                  style={{ textAlign: "left" }}
                >
                  <span className="kf-record-head">
                    <span className="kf-record-title">
                      <span className="kf-record-icon kf-record-icon--farm">
                        <img src={action.image} alt={action.label} className="kf-record-farm-img" loading="lazy" />
                      </span>
                      <span>
                        <strong>{action.label}</strong>
                        <span>{action.hint}</span>
                      </span>
                    </span>
                    <ChevronRight size={15} className="kf-muted" aria-hidden="true" />
                  </span>
                </button>
              );
            })}
          </div>
        </Panel>

        <Panel className="kf-panel--dark">
          <div className="kf-row kf-row--between" style={{ alignItems: "flex-start" }}>
            <div className="kf-grow" style={{ maxWidth: 720 }}>
              <div className="kf-row" style={{ marginBottom: 8 }}>
                <span className="kf-stat-icon" style={{ background: "rgba(134,239,172,0.16)", color: "var(--kf-green-300)" }}>
                  <BrainCircuit size={19} />
                </span>
                <Badge tone="green">Farm Assistant (AI)</Badge>
              </div>
              <h2 className="kf-panel-title">Need advice about your farm?</h2>
              <p className="kf-panel-subtitle" style={{ marginTop: 6, maxWidth: 620 }}>
                Ask a question about your chickens, cattle, finances or health. Answers are based on your own records.
              </p>
            </div>
            <Button variant="soft" icon={<ChevronRight size={16} />} onClick={() => onNavigate("advisor")}>
              Ask a question
            </Button>
          </div>
        </Panel>
      </div>

      <DailyRecordModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        onRecordSaved={async () => {
          await refreshSummary();
        }}
      />
    </main>
  );
}
