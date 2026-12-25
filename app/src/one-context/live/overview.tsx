import { useRef, useState, type ReactNode } from "react";
import { cx } from "@/utils/cx";
import { dayKey, useLive, type LiveState } from "./api";
import { BodyCard } from "./body";
import { PeopleCard, PlacesCard, TopicsCard, type GraphStatus, type Topic } from "./cards";
import { AskRow } from "./chat";
import { DayView } from "./dayview";
import { FinanceCard } from "./finance";
import { cardId, WIDGETS, type Layout, type WidgetId } from "./layout";
import { LoopsCard } from "./loops";
import { useTip } from "./panel";
import { WeekCard } from "./week";

/** The home screen: the widgets they picked, in their order. */
export function OverviewPage({ st, layout }: { st: LiveState; layout: Layout }) {
  const graph = useLive<{ status: GraphStatus; topics: Topic[] }>("/api/graph", ["graph", "sources"], 30_000);
  const [day, setDay] = useState(() => dayKey(Date.now(), st.zone));
  const dayCard = useRef<HTMLDivElement>(null);
  const tip = useTip();
  const shown = layout.widgets.filter((w) => w.on).map((w) => WIDGETS.find((x) => x.id === w.id)!);
  const showDay = shown.some((w) => w.id === "day")
    ? (d: string) => {
        setDay(d);
        dayCard.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    : undefined;

  // These answers come from this Mac in a blink, so wait for them instead of flashing empty cards.
  if (graph.loading || !layout.ready) return null;

  const widget: Record<WidgetId, () => ReactNode> = {
    ask: () => <AskRow />,
    loops: () => <LoopsCard st={st} tip={tip.bind} />,
    day: () => <DayView st={st} day={day} setDay={setDay} tip={tip.bind} />,
    week: () => <WeekCard onDay={showDay} tip={tip.bind} />,
    body: () => <BodyCard st={st} tip={tip.bind} />,
    finance: () => <FinanceCard st={st} tip={tip.bind} />,
    people: () => <PeopleCard tip={tip.bind} />,
    topics: () => <TopicsCard topics={graph.data?.topics || []} status={graph.data?.status || null} reload={graph.reload} tip={tip.bind} />,
    places: () => <PlacesCard onDay={showDay} tip={tip.bind} />,
  };
  // Half cards next to each other pair up. One left on its own takes the row.
  let left = true;
  const wide = shown.map((w, i) => {
    if (!w.half) return (left = true);
    const alone = left && !shown[i + 1]?.half;
    left = alone || !left;
    return alone;
  });

  return (
    <div className="@container mx-auto w-full max-w-[860px] px-7 pt-5 pb-10 max-sm:px-4 max-sm:pt-2">
      <div className="grid grid-cols-1 gap-3.5 max-sm:gap-3 @[560px]:grid-cols-2">
        {shown.map((w, i) => (
          <div key={w.id} id={cardId(w.id)} ref={w.id === "day" ? dayCard : undefined} className={cx("min-w-0 scroll-my-5 empty:hidden", wide[i] && "@[560px]:col-span-2")}>
            {widget[w.id]()}
          </div>
        ))}
      </div>
      {tip.node}
    </div>
  );
}
