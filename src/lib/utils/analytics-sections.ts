/**
 * The analytics page's sections, in page order: the jump links' ids and
 * labels. The page decides which are shown; the landing-page walkthrough
 * draws the same row without mounting it, so the list lives here, with no
 * imports, rather than in either of them.
 */
export const ANALYTICS_SECTIONS = [
  { id: "activity", label: "Activity" },
  { id: "adherence", label: "Adherence" },
  { id: "compare", label: "Compare" },
  { id: "trend", label: "Over time" },
  { id: "consistency", label: "Consistency" },
  { id: "patterns", label: "Patterns" },
  { id: "timing", label: "Timing" },
  { id: "medications", label: "Medications" },
  { id: "as-needed", label: "As needed" },
  { id: "side-effects", label: "Side effects" },
  { id: "stock", label: "Stock" },
  { id: "recent", label: "Recent" },
] as const;

export type AnalyticsSectionId = (typeof ANALYTICS_SECTIONS)[number]["id"];
