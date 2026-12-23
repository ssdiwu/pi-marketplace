// ---------------------------------------------------------------------------
// renderResult — collapsible markdown rendering for tool output
// ---------------------------------------------------------------------------
//
// Inspired by pi-tinyfish:
//   https://github.com/ssdiwu/pi-tinyfish/blob/main/src/render.ts
//
// Default `renderResult` body for the 4 pi-marketplace tools.
//
// - isPartial → "⏳ Running..." placeholder (avoids re-rendering big markdown
//   on every event).
// - !expanded → one-line summary + "ctrl+o to expand" hint. Summary is the
//   pre-formatted string the caller passes (it should already include the
//   relevant count / status from `details`).
// - expanded → full markdown from `content`. The `Markdown` component handles
//   wrapping and theme colors.
//
// Tools that need fully custom rendering should write their own
// `renderResult` and skip this helper.
// ---------------------------------------------------------------------------

// No host TUI imports: pi and omp (>= 19.8, which dropped pi-tui) both accept
// a plain rows object `{ render(width), invalidate() }`.
export interface RowsComponent {
  render(width: number): string[];
  invalidate(): void;
}

function rows(lines: (width: number) => string[]): RowsComponent {
  return { render: lines, invalidate() {} };
}

function wrapPlain(text: string, width: number): string[] {
  const w = Math.max(1, width);
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const chars = Array.from(line);
    if (chars.length === 0) out.push("");
    for (let i = 0; i < chars.length; i += w) out.push(chars.slice(i, i + w).join(""));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Types — match the shape pi passes to renderResult
// ---------------------------------------------------------------------------

export interface ToolResultLike {
  content: Array<{ type: string; text?: string }>;
  details?: Record<string, unknown>;
}

export interface RenderOptions {
  expanded: boolean;
  isPartial: boolean;
}

// ---------------------------------------------------------------------------
// Shared collapsible markdown renderer
// ---------------------------------------------------------------------------

export function renderCollapsibleMarkdown(
  result: ToolResultLike,
  options: RenderOptions,
  theme: { fg: (color: string, text: string) => string },
  summary: string,
): RowsComponent {
  if (options.isPartial) {
    const line = theme.fg("warning", "⏳ Running...");
    return rows(() => [line]);
  }

  if (!options.expanded) {
    const line = `${theme.fg("success", summary)}  ${theme.fg("dim", "(ctrl+o to expand)")}`;
    return rows(() => [line]);
  }

  const text = result.content
    .filter(
      (c): c is { type: "text"; text: string } =>
        c.type === "text" && typeof c.text === "string",
    )
    .map((c) => c.text)
    .join("\n");

  return rows((width) => wrapPlain(text, width));
}

// ---------------------------------------------------------------------------
// Risk badge helper — shared by audit and install summaries
// ---------------------------------------------------------------------------

const RISK_EMOJI: Record<string, string> = {
  critical: "🔴",
  high: "🟠",
  medium: "🟡",
  low: "🟢",
  info: "⚪",
};

export function formatRiskBadge(risk: string): string {
  const emoji = RISK_EMOJI[risk] ?? "⚪";
  return `${emoji} ${risk.toUpperCase()}`;
}
