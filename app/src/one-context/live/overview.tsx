import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { cx } from "@/utils/cx";
import { api, dayKey, useLive, type LiveState } from "./api";
import { BodyCard } from "./body";
import { PeopleCard, PlacesCard, TopicsCard, type GraphStatus, type Topic } from "./cards";
import { AskRow } from "./chat";
import { DayView } from "./dayview";
import { FinanceCard } from "./finance";
import { cardId, WIDGETS, type Layout, type WidgetId } from "./layout";
import { LoopsCard } from "./loops";
import { useTip } from "./panel";
import { WeekCard } from "./week";

/** Asked after real use (server/src/feedback.mjs decides when): one row on home, the note itself in a modal. */
function FeedbackAsk() {
  const { data } = useLive<{ ask: boolean }>("/api/feedback", ["settings", "activity"]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [email, setEmail] = useState("");
  const [done, setDone] = useState(false);
  if (done || !data?.ask) return null;
  const answer = (body: { text: string; email: string } | { later: true }) => {
    setOpen(false);
    setDone(true);
    void api("/api/feedback", { body }).catch(() => {});
  };
  const field = "w-full rounded-2lg bg-background-tertiary-default px-2.5 py-2 font-sans text-body-regular text-text-primary outline-none ring-2 ring-inset ring-transparent placeholder:text-text-tertiary hover:ring-border-button-hover focus:ring-border-button-active";
  return (
    <section aria-label="Give us feedback" className="mb-3.5 flex items-center gap-3 rounded-[20px] bg-background-secondary-default py-2.5 pr-2.5 pl-[18px] max-sm:mb-3">
      <p className="min-w-0 flex-1 truncate text-body-medium text-text-primary">Give us feedback</p>
      <Button size="small" variant="ghost" onClick={() => answer({ later: true })}>
        Not now
      </Button>
      <Button size="small" variant="primary" onClick={() => setOpen(true)}>
        Write a note
      </Button>
      <Modal isOpen={open} onOpenChange={setOpen}>
        <ModalHeader title="Give us feedback" description="Full Circle is an early free product, a few words on what's working and what isn't would really help." />
        <ModalBody className="flex flex-col gap-2">
          <textarea aria-label="Feedback" autoFocus rows={4} maxLength={4000} placeholder="What's working? What's missing?" value={text} onChange={(e) => setText(e.target.value)} className={cx(field, "resize-none")} />
          <input aria-label="Email" type="email" placeholder="Email, if you'd like a reply (optional)" value={email} onChange={(e) => setEmail(e.target.value)} className={cx(field, "h-9 py-0")} />
        </ModalBody>
        <ModalFooter>
          <Button size="small" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button size="small" variant="primary" disabled={!text.trim()} onClick={() => answer({ text: text.trim(), email: email.trim() })}>
            Send
          </Button>
        </ModalFooter>
      </Modal>
    </section>
  );
}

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
      <FeedbackAsk />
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
