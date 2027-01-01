import React, { useState, useMemo, useRef } from 'react';
import { AnimatePresence, m } from 'motion/react';
import NumberFlow, { NumberFlowGroup } from '@number-flow/react';
import { SkillArtifacts } from '../types';
import {
  Folder,
  File,
  Code,
  Terminal,
  FileText,
  Download,
  Copy,
  Check,
  FlaskConical,
  CheckCircle2,
  XCircle,
  Info,
  AlertTriangle,
  ChevronRight,
} from 'lucide-react';
import { cn } from '../lib/utils';
import {
  buildPythonTestScript,
  getSkillMdZipPath,
  resolveArtifactZipPath,
  sanitizeSkillSlug,
} from '../lib/exportUtils';
import { PythonCodeViewer } from './PythonCodeViewer';

interface ArtifactsPanelProps {
  artifacts: SkillArtifacts | null;
  model?: string;
}

type TabId = 'folder' | 'skill' | 'optional' | 'evals' | 'python';

const TAB_ORDER: TabId[] = ['folder', 'skill', 'optional', 'evals', 'python'];

type TreeNode = {
  name: string;
  type: 'folder' | 'file';
  path: string;
  children: Record<string, TreeNode>;
};

function buildTree(items: { path: string; type: string }[]): TreeNode {
  const root: TreeNode = { name: 'root', type: 'folder', path: '', children: {} };

  items.forEach((item) => {
    const normalizedPath = item.path.replace(/^\/|\/$/g, '');
    if (!normalizedPath) return;

    const parts = normalizedPath.split('/');
    let current = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!current.children[part]) {
        current.children[part] = {
          name: part,
          type: i === parts.length - 1 ? (item.type as 'folder' | 'file') : 'folder',
          path: parts.slice(0, i + 1).join('/'),
          children: {},
        };
      } else if (i === parts.length - 1 && item.type === 'file') {
        current.children[part].type = 'file';
      }
      current = current.children[part];
    }
  });

  return root;
}

function TreeView({ node, level = 0 }: { node: TreeNode; level?: number }) {
  const children = Object.values(node.children).sort((a, b) => {
    if (a.type === 'folder' && b.type === 'file') return -1;
    if (a.type === 'file' && b.type === 'folder') return 1;
    return a.name.localeCompare(b.name);
  });

  if (children.length === 0) return null;

  return (
    <div className={cn('flex flex-col', level > 0 && 'ml-4 border-l border-zinc-800 pl-3 mt-0.5')}>
      {children.map((child) =>
        child.type === 'folder' ? (
          <details key={child.path} open className="group/dir">
            <summary className="list-none cursor-pointer flex items-center space-x-1.5 py-1.5 rounded-md select-none hover:text-blue-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400">
              <ChevronRight
                size={14}
                aria-hidden="true"
                className="text-zinc-500 shrink-0 transition-transform duration-150 motion-reduce:transition-none group-open/dir:rotate-90"
              />
              <Folder size={15} aria-hidden="true" className="text-blue-400 shrink-0" />
              <span className="truncate text-blue-400 font-medium">{child.name}</span>
            </summary>
            <TreeView node={child} level={level + 1} />
          </details>
        ) : (
          <div key={child.path} className="flex items-center space-x-2 py-1.5 pl-5 group">
            <File size={15} aria-hidden="true" className="text-zinc-400 shrink-0" />
            <span className="truncate text-zinc-300 group-hover:text-zinc-100 transition-colors">
              {child.name}
            </span>
          </div>
        )
      )}
    </div>
  );
}

export function ArtifactsPanel({ artifacts, model = 'gemini-helium' }: ArtifactsPanelProps) {
  const [activeTab, setActiveTab] = useState<TabId>('folder');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isZipping, setIsZipping] = useState(false);
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  const treeData = useMemo(() => {
    if (!artifacts) return null;
    return buildTree(artifacts.folderStructure);
  }, [artifacts]);

  const pythonCode = useMemo(() => {
    if (!artifacts) return '';
    return buildPythonTestScript(artifacts, model);
  }, [artifacts, model]);

  const skillStats = useMemo(() => {
    if (!artifacts) return { lines: 0, approxTokens: 0, status: 'ok' as const };
    const lines = artifacts.skillMdContent ? artifacts.skillMdContent.split(/\r?\n/).length : 0;
    const approxTokens = Math.ceil((artifacts.skillMdContent?.length || 0) / 4);
    const status =
      lines > 500 || approxTokens > 5000
        ? ('over' as const)
        : lines > 350 || approxTokens > 3500
          ? ('near' as const)
          : ('ok' as const);
    return { lines, approxTokens, status };
  }, [artifacts]);

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch (err) {
      console.error('Clipboard copy failed:', err);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = TAB_ORDER.indexOf(activeTab);
    let nextIndex: number | null = null;

    if (e.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % TAB_ORDER.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = TAB_ORDER.length - 1;
    }

    if (nextIndex !== null) {
      e.preventDefault();
      const nextTab = TAB_ORDER[nextIndex];
      setActiveTab(nextTab);
      tabRefs.current[nextTab]?.focus();
    }
  };

  if (!artifacts) {
    return (
      <main className="flex-1 flex items-center justify-center bg-zinc-950 text-zinc-500 p-6">
        <div className="text-center space-y-2">
          <Code aria-hidden="true" className="w-8 h-8 mx-auto opacity-40" />
          <p className="text-sm">Generated skill artifacts will appear here.</p>
        </div>
      </main>
    );
  }

  const skillSlug = sanitizeSkillSlug(artifacts.skillName);
  const triggerTests = artifacts.triggerTests || [];
  const evalChecklist = artifacts.evalChecklist || [];

  const installTargets: { id: string; label: string; text: string; copyable: boolean }[] = [
    {
      id: 'claude-project',
      label: 'Claude Code (Project / Team)',
      text: `mkdir -p .claude/skills && unzip ~/Downloads/${skillSlug}.zip -d .claude/skills`,
      copyable: true,
    },
    {
      id: 'claude-personal',
      label: 'Claude Code (Personal — all projects)',
      text: `mkdir -p ~/.claude/skills && unzip ~/Downloads/${skillSlug}.zip -d ~/.claude/skills`,
      copyable: true,
    },
    {
      id: 'gemini-project',
      label: 'Gemini CLI (Project / Team)',
      text: `mkdir -p .gemini/skills && unzip ~/Downloads/${skillSlug}.zip -d .gemini/skills`,
      copyable: true,
    },
    {
      id: 'gemini-personal',
      label: 'Gemini CLI (Personal — all projects)',
      text: `mkdir -p ~/.gemini/skills && unzip ~/Downloads/${skillSlug}.zip -d ~/.gemini/skills`,
      copyable: true,
    },
    {
      id: 'claude-app',
      label: 'Claude App (ZIP Upload)',
      text: `Upload ~/Downloads/${skillSlug}.zip directly in Settings → Capabilities → Skills.`,
      copyable: false,
    },
  ];

  const handleDownloadZip = async () => {
    if (isZipping) return;
    setIsZipping(true);
    try {
      // Lazy-load JSZip only when the user exports a skill bundle
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();

      zip.file(getSkillMdZipPath(artifacts.skillName), artifacts.skillMdContent);

      artifacts.optionalArtifacts.forEach((artifact) => {
        const safePath = resolveArtifactZipPath(artifacts.skillName, artifact.filePath);
        if (!safePath) return;
        zip.file(safePath, artifact.content);
      });

      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${skillSlug}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setIsZipping(false);
    }
  };

  const handleDownloadPythonTest = () => {
    const blob = new Blob([pythonCode], { type: 'text/x-python;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `test_${skillSlug.replace(/-/g, '_')}.py`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <main className="flex-1 flex flex-col bg-zinc-950 h-full overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-2 pt-2 border-b border-zinc-800 bg-zinc-900/50 shrink-0">
        <div
          role="tablist"
          aria-label="Skill artifacts"
          onKeyDown={handleTabKeyDown}
          className="flex items-center space-x-1 overflow-x-auto min-w-0"
        >
          <TabButton
            id="tab-folder"
            ref={(el) => {
              tabRefs.current.folder = el;
            }}
            active={activeTab === 'folder'}
            onClick={() => setActiveTab('folder')}
            icon={<Folder size={16} aria-hidden="true" />}
          >
            Structure
          </TabButton>
          <TabButton
            id="tab-skill"
            ref={(el) => {
              tabRefs.current.skill = el;
            }}
            active={activeTab === 'skill'}
            onClick={() => setActiveTab('skill')}
            icon={<FileText size={16} aria-hidden="true" />}
          >
            SKILL.md
          </TabButton>
          <TabButton
            id="tab-optional"
            ref={(el) => {
              tabRefs.current.optional = el;
            }}
            active={activeTab === 'optional'}
            onClick={() => setActiveTab('optional')}
            icon={<File size={16} aria-hidden="true" />}
            badge={artifacts.optionalArtifacts.length > 0 ? artifacts.optionalArtifacts.length : undefined}
          >
            Optional Artifacts
          </TabButton>
          <TabButton
            id="tab-evals"
            ref={(el) => {
              tabRefs.current.evals = el;
            }}
            active={activeTab === 'evals'}
            onClick={() => setActiveTab('evals')}
            icon={<FlaskConical size={16} aria-hidden="true" />}
            badge={triggerTests.length + evalChecklist.length > 0 ? triggerTests.length + evalChecklist.length : undefined}
          >
            Evals
          </TabButton>
          <TabButton
            id="tab-python"
            ref={(el) => {
              tabRefs.current.python = el;
            }}
            active={activeTab === 'python'}
            onClick={() => setActiveTab('python')}
            icon={<Terminal size={16} aria-hidden="true" />}
          >
            Python Test
          </TabButton>
        </div>
        <button
          type="button"
          disabled={isZipping}
          onClick={handleDownloadZip}
          className="flex items-center gap-2 px-3 py-1.5 mb-2 shrink-0 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          title="Download clean portable skill bundle as ZIP"
        >
          <Download size={16} aria-hidden="true" />
          <span>{isZipping ? 'Zipping…' : 'Download Skill ZIP'}</span>
        </button>
      </div>

      <div className="flex-1 overflow-auto p-4">
        <AnimatePresence mode="wait" initial={false}>
          {activeTab === 'folder' && (
            <m.div
              key="folder"
              role="tabpanel"
              aria-labelledby="tab-folder"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -2 }}
              transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
              className="space-y-6"
            >
              <section className="font-mono text-sm">
                <h2 className="text-zinc-400 mb-3 uppercase tracking-wider text-xs font-semibold font-sans">
                  Folder Structure
                </h2>
                <div className="bg-zinc-900 p-4 rounded-lg border border-zinc-800 overflow-x-auto">
                  {treeData && <TreeView node={treeData} />}
                </div>
              </section>

              <section>
                <div className="mb-3">
                  <h2 className="text-zinc-400 uppercase tracking-wider text-xs font-semibold">
                    Where to Install
                  </h2>
                  <p className="text-xs text-zinc-400 mt-1">
                    1. Click <strong className="text-zinc-200 font-medium">Download Skill ZIP</strong> above. 2. Run a command below from your repo root (or upload the ZIP directly).
                  </p>
                </div>
                <div className="bg-zinc-900 border border-zinc-800 rounded-lg divide-y divide-zinc-800/80">
                  {installTargets.map((target) => (
                    <div
                      key={target.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-zinc-200">{target.label}</div>
                        {target.copyable ? (
                          <code className="text-xs font-mono text-zinc-400 block truncate mt-0.5">
                            {target.text}
                          </code>
                        ) : (
                          <p className="text-xs text-zinc-400 mt-0.5">{target.text}</p>
                        )}
                      </div>
                      {target.copyable && (
                        <button
                          type="button"
                          onClick={() => handleCopy(target.text, target.id)}
                          aria-label={`Copy install command for ${target.label}`}
                          className="flex items-center gap-1.5 px-2.5 py-1.5 shrink-0 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 self-start sm:self-center"
                        >
                          {copiedId === target.id ? (
                            <>
                              <Check size={14} aria-hidden="true" className="text-green-400" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy size={14} aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <p className="mt-3 flex items-start gap-2 text-xs text-zinc-400">
                  <Info size={14} aria-hidden="true" className="shrink-0 mt-0.5 text-blue-400" />
                  <span>
                    Precedence when the same skill name exists in multiple scopes:{' '}
                    <strong>Company (managed)</strong> &gt; <strong>Personal</strong> (
                    <code className="font-mono text-zinc-300">~/.claude/skills/</code>) &gt;{' '}
                    <strong>Project</strong> (
                    <code className="font-mono text-zinc-300">.claude/skills/</code>).
                  </span>
                </p>
              </section>
            </m.div>
          )}

          {activeTab === 'skill' && (
            <m.div
              key="skill"
              role="tabpanel"
              aria-labelledby="tab-skill"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -2 }}
              transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
              className="h-full flex flex-col"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-zinc-400 uppercase tracking-wider text-xs font-semibold">
                    {skillSlug}/SKILL.md
                  </h2>
                  <NumberFlowGroup>
                    <span className="inline-flex items-center gap-1.5 text-xs text-zinc-400 tabular-nums">
                      <NumberFlow value={skillStats.lines} suffix=" lines" />
                      <span aria-hidden="true">·</span>
                      <NumberFlow value={skillStats.approxTokens} prefix="~" suffix=" tokens" />
                    </span>
                  </NumberFlowGroup>
                  {skillStats.status === 'ok' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-950/70 text-emerald-300 border border-emerald-800/60">
                      <CheckCircle2 size={12} aria-hidden="true" />
                      Within budget
                    </span>
                  )}
                  {skillStats.status === 'near' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-950/70 text-amber-300 border border-amber-700/60">
                      <Info size={12} aria-hidden="true" />
                      Near 500-line / 5k-token limit
                    </span>
                  )}
                  {skillStats.status === 'over' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-red-950/70 text-red-300 border border-red-800/60">
                      <AlertTriangle size={12} aria-hidden="true" />
                      Over budget
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(artifacts.skillMdContent, 'skill-md')}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                >
                  {copiedId === 'skill-md' ? (
                    <>
                      <Check size={14} aria-hidden="true" className="text-green-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy size={14} aria-hidden="true" />
                      <span>Copy SKILL.md</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="bg-zinc-900 p-4 rounded-lg border border-zinc-800 overflow-auto flex-1 text-sm font-mono text-zinc-300 whitespace-pre-wrap">
                {artifacts.skillMdContent}
              </pre>
            </m.div>
          )}

          {activeTab === 'optional' && (
            <m.div
              key="optional"
              role="tabpanel"
              aria-labelledby="tab-optional"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -2 }}
              transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
              className="h-full flex flex-col"
            >
              <h2 className="text-zinc-400 mb-4 uppercase tracking-wider text-xs font-semibold">
                Optional Artifacts
              </h2>
              {artifacts.optionalArtifacts.length === 0 ? (
                <p className="text-zinc-500 italic text-sm">No optional artifacts generated.</p>
              ) : (
                <div className="space-y-6">
                  {artifacts.optionalArtifacts.map((artifact, i) => (
                    <div key={`${artifact.filePath}-${i}`}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="bg-zinc-800 text-zinc-300 px-3 py-1.5 text-xs font-mono rounded-t-lg border border-zinc-700 border-b-0 inline-block">
                          {artifact.filePath}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(artifact.content, `artifact-${i}`)}
                          aria-label={`Copy ${artifact.filePath}`}
                          className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                        >
                          {copiedId === `artifact-${i}` ? (
                            <>
                              <Check size={14} aria-hidden="true" className="text-green-400" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy size={14} aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="bg-zinc-900 p-4 rounded-b-lg rounded-tr-lg border border-zinc-800 overflow-auto text-sm font-mono text-zinc-300 whitespace-pre-wrap">
                        {artifact.content}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </m.div>
          )}

          {activeTab === 'evals' && (
            <m.div
              key="evals"
              role="tabpanel"
              aria-labelledby="tab-evals"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -2 }}
              transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
              className="space-y-8"
            >
              <section>
                <div className="mb-3">
                  <h2 className="text-zinc-300 uppercase tracking-wider text-xs font-semibold">
                    1. Did it open? — Trigger Tests
                  </h2>
                  <p className="text-xs text-zinc-400 mt-1">
                    Run each prompt in a fresh session (so earlier turns don&apos;t bias routing). Near-miss negatives verify your description isn&apos;t overly broad.
                  </p>
                </div>
                {triggerTests.length === 0 ? (
                  <p className="text-zinc-500 text-sm italic">
                    No trigger tests on this skill yet. Ask the assistant to generate trigger tests and a compliance checklist.
                  </p>
                ) : (
                  <div className="bg-zinc-900 border border-zinc-800 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <caption className="sr-only">Trigger accuracy test prompts for {artifacts.skillName}</caption>
                      <thead>
                        <tr className="border-b border-zinc-800 text-xs uppercase tracking-wider text-zinc-400">
                          <th scope="col" className="px-4 py-2.5 font-semibold">User Prompt</th>
                          <th scope="col" className="px-4 py-2.5 font-semibold w-44">Expected</th>
                          <th scope="col" className="px-4 py-2.5 font-semibold">Why</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/70">
                        {triggerTests.map((tc, idx) => (
                          <tr key={idx} className="align-top">
                            <td className="px-4 py-3 font-mono text-xs text-zinc-200">&ldquo;{tc.prompt}&rdquo;</td>
                            <td className="px-4 py-3">
                              {tc.shouldTrigger ? (
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-950/70 text-emerald-300 border border-emerald-800/60">
                                  <CheckCircle2 size={13} aria-hidden="true" />
                                  Should trigger
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-zinc-800 text-zinc-300 border border-zinc-700">
                                  <XCircle size={13} aria-hidden="true" />
                                  Should NOT trigger
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs text-zinc-400">{tc.reason || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section>
                <div className="mb-3">
                  <h2 className="text-zinc-300 uppercase tracking-wider text-xs font-semibold">
                    2. Did it obey? — Compliance Checklist
                  </h2>
                  <p className="text-xs text-zinc-400 mt-1">
                    Run the sample prompt twice in separate sessions — once without the skill and once with it — and score both against this checklist. If the baseline scores just as well, tighten or delete the skill.
                  </p>
                </div>
                {evalChecklist.length === 0 ? (
                  <p className="text-zinc-500 text-sm italic">
                    No compliance checklist on this skill yet.
                  </p>
                ) : (
                  <ol className="bg-zinc-900 border border-zinc-800 rounded-lg divide-y divide-zinc-800/70">
                    {evalChecklist.map((criterion, idx) => (
                      <li key={idx} className="px-4 py-3 flex items-start gap-3 text-sm text-zinc-200">
                        <span className="text-xs font-mono text-zinc-500 tabular-nums mt-0.5">{idx + 1}.</span>
                        <span>{criterion}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              <section>
                <div className="flex items-center justify-between mb-2">
                  <h2 className="text-zinc-400 uppercase tracking-wider text-xs font-semibold">
                    Sample Prompt
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleCopy(artifacts.samplePromptText, 'sample-prompt')}
                    className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                  >
                    {copiedId === 'sample-prompt' ? (
                      <>
                        <Check size={14} aria-hidden="true" className="text-green-400" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy size={14} aria-hidden="true" />
                        <span>Copy Prompt</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="bg-zinc-900 p-4 rounded-lg border border-zinc-800 text-xs font-mono text-zinc-300 whitespace-pre-wrap">
                  {artifacts.samplePromptText}
                </pre>
              </section>
            </m.div>
          )}

          {activeTab === 'python' && (
            <m.div
              key="python"
              role="tabpanel"
              aria-labelledby="tab-python"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -2 }}
              transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
              className="h-full flex flex-col"
            >
              <PythonCodeViewer
                code={pythonCode}
                filename={`test_${skillSlug.replace(/-/g, '_')}.py`}
                copiedId={copiedId}
                onCopy={handleCopy}
                onDownload={handleDownloadPythonTest}
              />
            </m.div>
          )}
        </AnimatePresence>
      </div>
    </main>
  );
}

interface TabButtonProps {
  id: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  icon: React.ReactNode;
  badge?: number;
}

const TabButton = React.forwardRef<HTMLButtonElement, TabButtonProps>(function TabButton(
  { id, active, onClick, children, icon, badge },
  ref
) {
  return (
    <button
      ref={ref}
      id={id}
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      className={cn(
        'relative flex items-center space-x-2 px-3 py-2 rounded-t-md text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-400',
        active
          ? 'bg-zinc-800/80 text-white'
          : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40'
      )}
    >
      {icon}
      <span>{children}</span>
      {badge !== undefined && (
        <span className="ml-1 px-1.5 py-0.5 text-[11px] rounded-full bg-zinc-700/80 text-zinc-200 tabular-nums">
          <NumberFlow value={badge} />
        </span>
      )}
      {active && (
        <m.span
          layoutId="artifact-tab-indicator"
          aria-hidden="true"
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 border-b-2 border-blue-400"
        />
      )}
    </button>
  );
});
