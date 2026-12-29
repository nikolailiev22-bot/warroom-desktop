/* oxlint-disable t3code/no-untranslated-copy, shadcn/no-raw-colors, shadcn/no-arbitrary-values, react/no-array-index-key -- Isolated WarRoom rich markdown renderer */
/** Safe rich Markdown renderer for WarRoom messages (headings, tables, lists, blockquotes, code blocks, severity badges, and @mentions). */

import { CopyIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*(?!\s)[^*\n]+(?<!\s)\*|\[(?:BLOCKER|WARNING|NIT)\]|(?<![\w.@/])@[a-z][a-z0-9_-]{0,31}\b(?![/.]))/gi;

function renderInline(text: string): ReactNode[] {
  return text.split(INLINE_TOKEN_RE).map((tok, i) => {
    if (!tok) return null;
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      return (
        <code
          key={i}
          className="rounded-md bg-white/[0.08] px-1.5 py-0.5 font-mono text-[12px] text-sky-200"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return (
        <strong key={i} className="font-semibold text-white">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return (
        <em key={i} className="italic text-slate-200">
          {tok.slice(1, -1)}
        </em>
      );
    }
    const upper = tok.toUpperCase();
    if (upper === "[BLOCKER]") {
      return (
        <span
          key={i}
          className="rounded border border-rose-400/50 bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-200"
        >
          BLOCKER
        </span>
      );
    }
    if (upper === "[WARNING]") {
      return (
        <span
          key={i}
          className="rounded border border-amber-400/50 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-200"
        >
          WARNING
        </span>
      );
    }
    if (upper === "[NIT]") {
      return (
        <span
          key={i}
          className="rounded border border-slate-400/40 bg-slate-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300"
        >
          NIT
        </span>
      );
    }
    if (tok.startsWith("@")) {
      return (
        <span
          key={i}
          className="rounded-md bg-sky-500/18 px-1.5 py-0.5 font-mono text-[12px] font-medium text-sky-300"
        >
          {tok}
        </span>
      );
    }
    return tok;
  });
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

const ATTACHMENT_LINE_RE =
  /^\[Attached image:\s*([^|\]]+?)\s*\|\s*path:\s*([^|\]]+?)\s*\|\s*preview:\s*(\/api\/war-room\/rooms\/\d+\/attachments\/[a-f0-9]{16}\.(?:png|jpg|webp|gif))\]$/i;

function AuthenticatedAttachmentImage({
  name,
  route,
  loadImageUrl,
}: {
  readonly name: string;
  readonly route: string;
  readonly loadImageUrl?: ((route: string) => Promise<string>) | undefined;
}) {
  const [loaded, setLoaded] = useState<{
    readonly route: string;
    readonly src: string | null;
    readonly failed: boolean;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds an allocated blob ObjectURL for the authenticated attachment image until unmount
  useEffect(() => {
    if (!loadImageUrl) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    void loadImageUrl(route)
      .then((url) => {
        if (cancelled) {
          if (url.startsWith("blob:")) URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url.startsWith("blob:") ? url : null;
        setLoaded({ route, src: url, failed: false });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ route, src: null, failed: true });
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [route, loadImageUrl]);

  const current = loaded?.route === route ? loaded : null;
  const src = loadImageUrl ? (current?.src ?? null) : route;
  const failed = Boolean(loadImageUrl && current?.failed);

  return (
    <div className="inline-flex flex-col gap-1.5 rounded-xl border border-white/10 bg-[#080c15] p-2">
      {src ? (
        <img src={src} alt={name} className="max-h-56 max-w-full rounded-lg object-contain" />
      ) : failed ? (
        <div className="rounded-lg bg-white/[0.04] px-3 py-2 text-[11px] text-slate-400">
          Preview unavailable
        </div>
      ) : (
        <div className="h-24 w-40 animate-pulse rounded-lg bg-white/[0.05]" />
      )}
      <span className="font-mono text-[10px] text-slate-400">{name}</span>
    </div>
  );
}

function renderMarkdownBlocks(
  chunk: string,
  loadImageUrl?: (route: string) => Promise<string>,
): ReactNode[] {
  const lines = chunk.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const attMatch = ATTACHMENT_LINE_RE.exec(line.trim());
    if (attMatch) {
      const attName = attMatch[1]!.trim();
      const attRoute = attMatch[3]!.trim();
      nodes.push(
        <AuthenticatedAttachmentImage
          key={`img-${i}`}
          name={attName}
          route={attRoute}
          loadImageUrl={loadImageUrl}
        />,
      );
      i += 1;
      continue;
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      nodes.push(<hr key={`hr-${i}`} className="my-2 border-white/10" />);
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const content = renderInline(headingMatch[2]!);
      if (level === 1) {
        nodes.push(
          <h3 key={i} className="pt-1 text-base font-semibold tracking-tight text-white">
            {content}
          </h3>,
        );
      } else if (level === 2) {
        nodes.push(
          <h4 key={i} className="pt-1 text-sm font-semibold text-sky-200">
            {content}
          </h4>,
        );
      } else {
        nodes.push(
          <h5 key={i} className="pt-0.5 text-[13px] font-semibold text-slate-100">
            {content}
          </h5>,
        );
      }
      i += 1;
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim().length > 0) {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      nodes.push(
        <div key={`tbl-${i}`} className="overflow-x-auto rounded-xl border border-white/10">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-white/[0.04] text-slate-200">
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi} className="border-b border-white/10 px-3 py-1.5 font-semibold">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {rows.map((row, ri) => (
                <tr key={ri} className="hover:bg-white/[0.02]">
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-3 py-1.5 text-slate-300">
                      {renderInline(row[ci] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i += 1;
      }
      nodes.push(
        <blockquote
          key={`bq-${i}`}
          className="border-l-2 border-sky-400/50 bg-sky-500/[0.06] py-1.5 pr-3 pl-3 text-slate-200"
        >
          {quoteLines.map((ql, qi) => (
            <p key={qi}>{renderInline(ql)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*]\s+/, ""));
        i += 1;
      }
      nodes.push(
        <ul key={`ul-${i}`} className="list-disc space-y-1 pl-5 text-slate-200">
          {items.map((item, li) => (
            <li key={li}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ""));
        i += 1;
      }
      nodes.push(
        <ol key={`ol-${i}`} className="list-decimal space-y-1 pl-5 text-slate-200">
          {items.map((item, li) => (
            <li key={li}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (gather contiguous normal lines)
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim().length > 0 &&
      !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i]!) &&
      !ATTACHMENT_LINE_RE.test(lines[i]!.trim()) &&
      !/^(#{1,3})\s+/.test(lines[i]!.trim()) &&
      !/^\s*[-*]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!) &&
      !/^\s*>\s?/.test(lines[i]!) &&
      !(lines[i]!.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
    ) {
      para.push(lines[i]!);
      i += 1;
    }
    nodes.push(
      <p key={`p-${i}`} className="whitespace-pre-wrap break-words">
        {renderInline(para.join("\n"))}
      </p>,
    );
  }

  return nodes;
}

export function RichMarkdown({
  body,
  loadImageUrl,
}: {
  readonly body: string;
  readonly loadImageUrl?: ((route: string) => Promise<string>) | undefined;
}) {
  const segments = body.split(/```/);
  return (
    <div className="space-y-2 text-[13.5px] leading-relaxed text-slate-100/95">
      {segments.map((seg, idx) => {
        if (idx % 2 === 1) {
          const nl = seg.indexOf("\n");
          const lang = nl >= 0 ? seg.slice(0, nl).trim() : "";
          const code = nl >= 0 ? seg.slice(nl + 1) : seg;
          return (
            <div
              key={idx}
              className="overflow-hidden rounded-xl border border-white/10 bg-[#070a11]"
            >
              <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.03] px-3 py-1 text-[10px] font-mono text-slate-400">
                <span>{lang || "code"}</span>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 hover:text-white"
                  onClick={() => void navigator.clipboard?.writeText(code)}
                >
                  <CopyIcon className="size-3" />
                  Copy
                </button>
              </div>
              <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-slate-200">
                <code>{code}</code>
              </pre>
            </div>
          );
        }
        if (!seg.trim()) return null;
        return (
          <div key={idx} className="space-y-2">
            {renderMarkdownBlocks(seg, loadImageUrl)}
          </div>
        );
      })}
    </div>
  );
}
