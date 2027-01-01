import React, { useMemo } from 'react';
import { Copy, Check, Download, Terminal, FileCode2 } from 'lucide-react';
import { tokenizePythonLines, PythonTokenType } from '../lib/pythonHighlight';

interface PythonCodeViewerProps {
  code: string;
  filename: string;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
  onDownload: () => void;
}

const TOKEN_CLASSES: Record<PythonTokenType, string> = {
  plain: 'text-zinc-200',
  comment: 'text-zinc-500 italic',
  string: 'text-emerald-300',
  keyword: 'text-violet-400 font-medium',
  builtin: 'text-cyan-300',
  function: 'text-sky-300',
  decorator: 'text-amber-300',
  number: 'text-amber-300',
  operator: 'text-zinc-400',
};

export function PythonCodeViewer({
  code,
  filename,
  copiedId,
  onCopy,
  onDownload,
}: PythonCodeViewerProps) {
  const lines = useMemo(() => tokenizePythonLines(code), [code]);
  const runCommand = `python3 ${filename} --judge`;

  return (
    <div className="h-full flex flex-col rounded-xl border border-zinc-800 bg-[#0d1117] overflow-hidden shadow-lg">
      {/* IDE Window Header / File Tab Bar */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-[#161b22] border-b border-zinc-800/90 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="hidden sm:flex items-center gap-1.5" aria-hidden="true">
            <span className="w-2.5 h-2.5 rounded-full bg-zinc-700" />
            <span className="w-2.5 h-2.5 rounded-full bg-zinc-700" />
            <span className="w-2.5 h-2.5 rounded-full bg-zinc-700" />
          </div>
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#0d1117] border border-zinc-800 min-w-0">
            <FileCode2 size={14} aria-hidden="true" className="text-sky-400 shrink-0" />
            <span className="text-xs font-mono text-zinc-200 truncate">{filename}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onCopy(code, 'python-code')}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-zinc-800/90 hover:bg-zinc-700 text-zinc-200 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            {copiedId === 'python-code' ? (
              <>
                <Check size={13} aria-hidden="true" className="text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy size={13} aria-hidden="true" />
                <span>Copy</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onDownload}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-blue-600/90 hover:bg-blue-600 text-white rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            <Download size={13} aria-hidden="true" />
            <span>Download .py</span>
          </button>
        </div>
      </div>

      {/* Scrollable Code Surface with Line-Number Gutter */}
      <div className="flex-1 overflow-auto font-mono text-[13px] leading-6">
        <table className="w-full border-collapse">
          <tbody className="divide-y divide-transparent">
            {lines.map((tokens, idx) => (
              <tr key={idx} className="hover:bg-zinc-800/35 transition-colors">
                <td
                  aria-hidden="true"
                  className="select-none text-right pr-4 pl-3 text-xs text-zinc-600 tabular-nums align-top w-12 border-r border-zinc-800/70 bg-[#0d1117] sticky left-0"
                >
                  {idx + 1}
                </td>
                <td className="pl-4 pr-6 whitespace-pre align-top">
                  {tokens.length === 0 ? (
                    ' '
                  ) : (
                    tokens.map((tok, tIdx) => (
                      <span key={tIdx} className={TOKEN_CLASSES[tok.type]}>
                        {tok.value}
                      </span>
                    ))
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* IDE Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#161b22] border-t border-zinc-800/90 text-[11px] text-zinc-400 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal size={12} aria-hidden="true" className="text-zinc-500 shrink-0" />
          <code className="font-mono text-zinc-300 truncate">{runCommand}</code>
          <button
            type="button"
            onClick={() => onCopy(runCommand, 'python-run-cmd')}
            aria-label="Copy Python run command"
            className="text-zinc-400 hover:text-zinc-100 p-0.5 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            {copiedId === 'python-run-cmd' ? (
              <Check size={12} aria-hidden="true" className="text-emerald-400" />
            ) : (
              <Copy size={12} aria-hidden="true" />
            )}
          </button>
        </div>
        <div className="flex items-center gap-3 tabular-nums shrink-0">
          <span>Python 3</span>
          <span>UTF-8</span>
          <span>{lines.length} lines</span>
        </div>
      </div>
    </div>
  );
}
