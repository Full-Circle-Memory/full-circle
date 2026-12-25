// A card fed by one connected source. It says how to connect that source when it isn't.
import type { ReactNode } from "react";
import { Button } from "@/components/base/buttons/button";
import type { LiveState } from "./api";
import { Card } from "./cards";
import { Quiet, type Tip } from "./panel";

export interface Props {
  st: LiveState;
  tip: Tip;
}

export function Fed<T>({ st, id, title, path, height, hint, tip, invite, empty, children }: Props & { id: string; title: string; path: string; height: number; hint?: string; invite: string; empty: string; children: (d: T) => ReactNode }) {
  const s = st.sources.find((x) => x.id === id);
  // Not on this Mac but kept: it came from a paired one.
  const live = s && (s.enabled || s.state === "not_found");
  return (
    <Card<{ data: T | null }> title={title} path={path} on={["items", "sources"]} height={live ? height : 72} fit hint={hint} tip={tip}>
      {({ data }) => {
        if (live && data != null) return children(data);
        const on = s?.enabled && s.state === "available";
        const open = `${on ? "Set up" : s?.count ? "Turn on" : "Connect"} ${s?.name || ""}`;
        return (
          <Quiet
            action={
              // On, but with something kept or on its way, there is nothing to set up.
              !(on && (s.count || s.syncing)) && (
                <Button size="small" variant="secondary" onClick={() => (location.hash = `#source/${id}`)}>
                  {open}
                </Button>
              )
            }
          >
            {!on ? invite : s.count || !s.syncing ? empty : `Reading ${s.name} for the first time.`}
          </Quiet>
        );
      }}
    </Card>
  );
}
