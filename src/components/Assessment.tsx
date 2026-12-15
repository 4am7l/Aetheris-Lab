import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { Accordion, AccordionDetails, AccordionSummary, Button } from "@mui/material";
import { useLanguage } from "../text";
import { Icon } from "../ui";
import "./assessment.css";

type Expansion = { all: boolean; overrides: Record<string, boolean> };
const initial: Expansion = { all: false, overrides: {} };
const Scope = createContext<{ state: Expansion; change: (id:string, open:boolean)=>void }>({ state: initial, change: () => {} });

export function Assessment({ children }: { children: ReactNode }) {
  const [state, set] = useState(initial);
  function change(id: string, open: boolean) {
    if (id === "*") return set({ all: open, overrides: {} });
    set(prev => ({ ...prev, overrides: { ...prev.overrides, [id]: open } }));
  }
  return <Scope.Provider value={{ state, change }}>{children}</Scope.Provider>;
}

export function Controls({ print = false }: { print?: boolean }) {
  const ar = useLanguage() === "ar";
  const { change } = useContext(Scope);
  return <div className="assessment-tools">
    <Button size="small" onClick={() => change("*", true)}>{ar ? "توسيع الكل" : "Expand all"}</Button>
    <Button size="small" onClick={() => change("*", false)}>{ar ? "طي الكل" : "Collapse all"}</Button>
    {print && <Button size="small" onClick={() => window.print()}>PDF</Button>}
  </div>;
}

export function Fold({ title, children, icon, count }: {
  title: string; children: ReactNode; icon?: string; count?: number | string;
}) {
  const id = useId();
  const { state, change } = useContext(Scope);
  return <Accordion className="assessment-fold" disableGutters elevation={0}
    expanded={state.overrides[id] ?? state.all} onChange={(_, open) => change(id, open)}
    slotProps={{ transition: { timeout: 170 }, heading: { component: icon ? "h3" : "h4" } }}>
    <AccordionSummary id={id} aria-controls={id+"-body"} expandIcon={<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 7l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2"/></svg>}>
      {icon && <Icon name={icon} />}<span>{title}</span>
      {count !== undefined && <small aria-hidden="true">{count}</small>}
    </AccordionSummary>
    <AccordionDetails>{children}</AccordionDetails>
  </Accordion>;
}
