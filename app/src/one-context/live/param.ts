import { useEffect, useState } from "react";

/** A setting of one card, kept in the address after the page: #overview?finance=worth. It survives a reload, and null takes it out. */
export function useParam(key: string) {
  const read = () => new URLSearchParams(location.hash.split("?")[1]).get(key);
  const [value, set] = useState(read);
  useEffect(() => {
    const f = () => set(read());
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const pick = (v: string | null) => {
    set(v);
    const [path, query] = location.hash.split("?");
    const q = new URLSearchParams(query);
    if (v === null) q.delete(key);
    else q.set(key, v);
    history.replaceState(null, "", `${path || "#"}${q.size ? `?${q}` : ""}`);
  };
  return [value, pick] as const;
}

/** Which of a card's views is open. The first one is the default and stays out of the address. */
export function useView<T extends string>(key: string, views: readonly T[]) {
  const [value, pick] = useParam(key);
  return [views.find((v) => v === value) || views[0], (v: T) => pick(v === views[0] ? null : v)] as const;
}
