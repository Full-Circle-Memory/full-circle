import { DirectionProvider } from "@/components/foundations/direction/direction";
import { LiveWindow } from "./one-context/live/app";

/** The live app. Deep links: #home, #sources, #source/imessage, #home?sheet=connect, #settings. */
export default function App() {
  const q = new URLSearchParams(location.search);
  const native = q.has("native") || "__OC_NATIVE__" in window;
  return (
    <DirectionProvider locale="en-US">
      {native || q.has("full") || innerWidth < 640 ? (
        <LiveWindow native={native} className="h-screen w-screen rounded-none shadow-none ring-0" />
      ) : (
        <div className="grid min-h-screen place-items-center bg-background-tertiary-default p-10">
          <LiveWindow />
        </div>
      )}
    </DirectionProvider>
  );
}
