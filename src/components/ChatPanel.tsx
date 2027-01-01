import React, { useState, useRef, useEffect, useCallback } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { ChatMessage, GenerationProgress, GenerationStageId } from '../types';
import {
  Send,
  Loader2,
  Bot,
  User,
  AlertTriangle,
  RotateCcw,
  Sparkles,
  Wrench,
  CheckCircle2,
  Circle,
  LogIn,
} from 'lucide-react';
import ReactMarkdown, { Components } from 'react-markdown';
import { cn } from '../lib/utils';

interface ChatPanelProps {
  messages: ChatMessage[];
  isLoading: boolean;
  progress: GenerationProgress | null;
  activeSkillName?: string;
  isSignedIn: boolean;
  isAuthReady: boolean;
  onRequireSignIn: () => void;
  onSendMessage: (message: string) => void;
  onReset: () => void;
}

const STARTER_PROMPTS = [
  {
    title: 'Review uncommitted changes',
    prompt:
      'Build a skill that reviews uncommitted git changes for bugs, security holes, and missing tests, capping output at 5 worst-first findings with breaking inputs and never editing files.',
  },
  {
    title: 'Write pytest coverage tests',
    prompt:
      'Build a skill with a Python helper script that finds untested public functions and writes pytest tests covering normal, edge, and failure cases without modifying source code.',
  },
  {
    title: 'Weekly stakeholder update',
    prompt:
      'Build a skill that turns the last 7 days of git commits into a concise 3-bullet update plus 1 risk for non-engineers, with no commit hashes or file names.',
  },
];

const PROGRESS_STEPS: { id: GenerationStageId; label: string }[] = [
  { id: 'thinking', label: 'Reasoning & skill architecture' },
  { id: 'structure', label: 'Naming & folder structure' },
  { id: 'skill_md', label: 'Writing SKILL.md instructions' },
  { id: 'artifacts', label: 'Generating scripts & references' },
  { id: 'evals', label: 'Building trigger tests & checklist' },
  { id: 'summary', label: 'Writing response summary' },
  { id: 'validating', label: 'Validating spec & security' },
];

const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="my-2.5 first:mt-0 last:mb-0 leading-relaxed text-zinc-200">{children}</p>
  ),
  h1: ({ children }) => (
    <h3 className="mt-3.5 mb-1.5 first:mt-0 text-sm font-semibold text-white">{children}</h3>
  ),
  h2: ({ children }) => (
    <h3 className="mt-3.5 mb-1.5 first:mt-0 text-sm font-semibold text-white">{children}</h3>
  ),
  h3: ({ children }) => (
    <h4 className="mt-3 mb-1 first:mt-0 text-xs font-semibold uppercase tracking-wider text-zinc-300">
      {children}
    </h4>
  ),
  ul: ({ children }) => (
    <ul className="my-2.5 pl-4 space-y-2 list-disc marker:text-zinc-500">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2.5 pl-4 space-y-2 list-decimal marker:text-zinc-500">{children}</ol>
  ),
  li: ({ children }) => <li className="leading-relaxed text-zinc-200 pl-0.5">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-white">{children}</strong>,
  hr: () => <hr className="my-3 border-zinc-700/70" />,
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-2 border-zinc-600 pl-3 text-zinc-400 italic">
      {children}
    </blockquote>
  ),
  pre: ({ children }) => (
    <pre className="my-2.5 p-3 rounded-lg bg-zinc-950 border border-zinc-800 overflow-x-auto text-xs font-mono text-zinc-200 [&_code]:bg-transparent [&_code]:border-0 [&_code]:p-0 [&_code]:text-zinc-200">
      {children}
    </pre>
  ),
  code: ({ className, children }) => {
    const isBlock = Boolean(className?.includes('language-'));
    if (isBlock) {
      return <code className="font-mono text-xs text-zinc-200">{children}</code>;
    }
    return (
      <code className="px-1.5 py-0.5 rounded bg-zinc-900/95 border border-zinc-700/70 font-mono text-[12px] text-sky-300 break-words">
        {children}
      </code>
    );
  },
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-blue-400 underline underline-offset-2 hover:text-blue-300"
    >
      {children}
    </a>
  ),
};

interface MessageBubbleProps {
  msg: ChatMessage;
  isLoading: boolean;
  isSignedIn: boolean;
  onFixWarnings: (warnings: string[]) => void;
}

const MessageBubble = React.memo(function MessageBubble({
  msg,
  isLoading,
  isSignedIn,
  onFixWarnings,
}: MessageBubbleProps) {
  return (
    <m.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
      className={cn('flex gap-3', msg.role === 'user' ? 'flex-row-reverse' : '')}
    >
      <div
        aria-hidden="true"
        className={cn(
          'w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5',
          msg.role === 'user' ? 'bg-blue-600 text-white' : 'bg-zinc-800 text-blue-400'
        )}
      >
        {msg.role === 'user' ? <User size={14} /> : <Bot size={14} />}
      </div>
      <div
        className={cn(
          'max-w-[84%] rounded-2xl px-3.5 py-2.5 text-sm',
          msg.role === 'user'
            ? 'bg-blue-600 text-white rounded-tr-sm'
            : 'bg-zinc-800/90 text-zinc-200 rounded-tl-sm border border-zinc-700/50'
        )}
      >
        {msg.role === 'user' ? (
          <div className="whitespace-pre-wrap leading-relaxed">{msg.text}</div>
        ) : (
          <div className="text-[13.5px] leading-relaxed break-words">
            <ReactMarkdown components={MARKDOWN_COMPONENTS}>{msg.text}</ReactMarkdown>

            {msg.validationWarnings && msg.validationWarnings.length > 0 && (
              <div
                role="status"
                className="mt-3.5 bg-amber-950/40 border border-amber-700/50 rounded-lg p-3 text-amber-200 text-xs space-y-2 not-prose"
              >
                <div className="flex items-center gap-1.5 font-semibold text-amber-400">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>Validation Warnings ({msg.validationWarnings.length})</span>
                </div>
                <ul className="list-disc list-inside space-y-1 text-amber-100/90">
                  {msg.validationWarnings.map((warning, idx) => (
                    <li key={idx}>{warning}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  disabled={isLoading || !isSignedIn}
                  onClick={() => onFixWarnings(msg.validationWarnings!)}
                  className="mt-1 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 font-medium transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  <Wrench size={12} aria-hidden="true" />
                  <span>Ask AI to fix these warnings</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </m.div>
  );
});

function LoadingProgressBubble({ progress }: { progress: GenerationProgress | null }) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (!progress?.startedAt) {
      setElapsedMs(0);
      return;
    }
    const update = () => setElapsedMs(Date.now() - progress.startedAt);
    update();
    const timer = window.setInterval(update, 100);
    return () => window.clearInterval(timer);
  }, [progress?.startedAt]);

  return (
    <m.div
      key="loading-bubble"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
      className="flex gap-3"
      aria-live="polite"
    >
      <div
        aria-hidden="true"
        className="w-7 h-7 rounded-full bg-zinc-800 text-blue-400 flex items-center justify-center shrink-0 mt-0.5"
      >
        <Bot size={14} />
      </div>
      <div className="flex-1 max-w-[88%] bg-zinc-900/95 border border-zinc-800 text-zinc-200 rounded-2xl rounded-tl-sm p-3.5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Loader2
              size={15}
              aria-hidden="true"
              className="text-blue-400 shrink-0 motion-safe:animate-spin"
            />
            <span className="text-xs font-medium text-zinc-100 truncate">
              {progress?.detail || 'Connecting to Vertex AI…'}
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-400 tabular-nums shrink-0">
            {progress && progress.streamedChars > 0 && (
              <span>{(progress.streamedChars / 1024).toFixed(1)} KB</span>
            )}
            <span>{(elapsedMs / 1000).toFixed(1)}s</span>
          </div>
        </div>

        {progress?.activeStage === 'thinking' && progress.thoughtPreview && (
          <p className="text-[11px] text-zinc-400 italic border-l-2 border-zinc-700 pl-2.5 leading-relaxed">
            {progress.thoughtPreview}
          </p>
        )}

        <ol className="space-y-1.5 text-xs">
          {PROGRESS_STEPS.map((step) => {
            const isDone =
              progress?.completedStages.includes(step.id) ||
              (step.id === 'validating' && progress?.activeStage === 'saving');
            const isActive =
              progress?.activeStage === step.id ||
              (step.id === 'validating' && progress?.activeStage === 'saving');

            return (
              <li key={step.id} className="space-y-1">
                <div className="flex items-center gap-2">
                  {isDone ? (
                    <CheckCircle2 size={13} aria-hidden="true" className="text-emerald-400 shrink-0" />
                  ) : isActive ? (
                    <Loader2
                      size={13}
                      aria-hidden="true"
                      className="text-blue-400 shrink-0 motion-safe:animate-spin"
                    />
                  ) : (
                    <Circle size={13} aria-hidden="true" className="text-zinc-700 shrink-0" />
                  )}
                  <span
                    className={cn(
                      'transition-colors',
                      isDone
                        ? 'text-zinc-400'
                        : isActive
                          ? 'text-zinc-100 font-medium'
                          : 'text-zinc-600'
                    )}
                  >
                    {step.id === 'validating' && progress?.activeStage === 'saving'
                      ? 'Saving to Firestore…'
                      : step.label}
                  </span>
                  {step.id === 'structure' && progress?.skillName && (
                    <code className="px-1.5 py-0.5 text-[10px] font-mono bg-zinc-800 border border-zinc-700/80 text-sky-300 rounded">
                      {progress.skillName}
                    </code>
                  )}
                </div>
                {step.id === 'artifacts' && progress && progress.artifactFiles.length > 0 && (
                  <div className="pl-5 flex flex-wrap gap-1">
                    {progress.artifactFiles.map((file) => (
                      <code
                        key={file}
                        className="px-1.5 py-0.5 text-[10px] font-mono bg-zinc-950 border border-zinc-800 text-zinc-400 rounded truncate max-w-[220px]"
                      >
                        {file}
                      </code>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </m.div>
  );
}

interface ChatComposerProps {
  isLoading: boolean;
  isSignedIn: boolean;
  isAuthReady: boolean;
  onRequireSignIn: () => void;
  onSendMessage: (message: string) => void;
}

function ChatComposer({
  isLoading,
  isSignedIn,
  isAuthReady,
  onRequireSignIn,
  onSendMessage,
}: ChatComposerProps) {
  const [input, setInput] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || isLoading || !isSignedIn) return;
    onSendMessage(trimmed);
    setInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submit();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  if (isAuthReady && !isSignedIn) {
    return (
      <div className="p-3.5 border-t border-zinc-800 bg-zinc-900/50 shrink-0">
        <div className="flex items-center justify-between gap-3 rounded-xl bg-zinc-900 border border-zinc-800 px-3.5 py-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-zinc-200">Sign in to generate skills</p>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              Vertex AI generation requires a Google account.
            </p>
          </div>
          <button
            type="button"
            onClick={onRequireSignIn}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            <LogIn size={14} aria-hidden="true" />
            <span>Sign In</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-3.5 border-t border-zinc-800 bg-zinc-900/50 shrink-0">
      <form onSubmit={handleSubmit} className="space-y-1.5">
        <label htmlFor="skill-prompt-input" className="sr-only">
          Describe your skill use case
        </label>
        <div className="relative flex items-end bg-zinc-800 border border-zinc-700 rounded-xl focus-within:ring-2 focus-within:ring-blue-500 focus-within:border-transparent transition-shadow">
          <textarea
            ref={textareaRef}
            id="skill-prompt-input"
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Describe your skill use case…"
            disabled={isLoading || !isSignedIn}
            className="w-full bg-transparent text-zinc-100 placeholder:text-zinc-500 pl-3.5 pr-12 py-2.5 text-sm resize-none focus:outline-none disabled:opacity-50 leading-relaxed max-h-40"
          />
          <button
            type="submit"
            disabled={!input.trim() || isLoading || !isSignedIn}
            aria-label="Send message"
            className="absolute right-2 bottom-2 p-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-40 disabled:hover:bg-blue-600 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            <Send size={15} aria-hidden="true" />
          </button>
        </div>
        <p className="text-[11px] text-zinc-500 px-1">
          Enter to send · Shift+Enter for new line
        </p>
      </form>
    </div>
  );
}

export function ChatPanel({
  messages,
  isLoading,
  progress,
  activeSkillName,
  isSignedIn,
  isAuthReady,
  onRequireSignIn,
  onSendMessage,
  onReset,
}: ChatPanelProps) {
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    messagesEndRef.current?.scrollIntoView({
      behavior: prefersReduced ? 'auto' : 'smooth',
    });
  }, [messages.length, isLoading, progress?.activeStage]);

  const handleFixWarnings = useCallback(
    (warnings: string[]) => {
      if (isLoading || !isSignedIn) return;
      const formatted = warnings.map((w, idx) => `${idx + 1}. ${w}`).join('\n');
      onSendMessage(`Please fix these validation warnings in the generated skill:\n${formatted}`);
    },
    [isLoading, isSignedIn, onSendMessage]
  );

  return (
    <aside
      aria-label="Skill builder conversation"
      className="w-full flex flex-col bg-zinc-950 h-full min-w-0"
    >
      <div className="px-4 py-3 border-b border-zinc-800 bg-zinc-900/50 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-zinc-100">Conversation</h2>
            {activeSkillName && (
              <span className="px-2 py-0.5 text-[11px] font-mono bg-zinc-800 border border-zinc-700 text-zinc-300 rounded-md truncate max-w-[180px]">
                {activeSkillName}
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            Describe a repeatable workflow to package as a portable Agent Skill.
          </p>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onReset}
            aria-label="Start new skill conversation"
            title="Start Over"
            className="p-2 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded-lg transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            <RotateCcw size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {messages.length === 0 ? (
          <div className="space-y-4 mt-4">
            <div className="text-center space-y-1.5 px-2">
              <p className="text-sm font-medium text-zinc-200">
                What repeatable job should your skill handle?
              </p>
              <p className="text-xs text-zinc-400">
                {isAuthReady && !isSignedIn
                  ? 'Sign in with Google below to generate and save portable Agent Skills.'
                  : 'Describe it in plain language, or pick an example to start:'}
              </p>
            </div>
            <div className="space-y-2">
              {STARTER_PROMPTS.map((starter) => (
                <button
                  key={starter.title}
                  type="button"
                  disabled={isLoading || !isSignedIn}
                  onClick={() => onSendMessage(starter.prompt)}
                  className="w-full text-left p-3 rounded-lg bg-zinc-900/70 hover:bg-zinc-900 border border-zinc-800 hover:border-zinc-700 transition-colors group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:opacity-50"
                >
                  <div className="flex items-center gap-2 text-xs font-medium text-zinc-200 group-hover:text-white">
                    <Sparkles size={13} aria-hidden="true" className="text-blue-400 shrink-0" />
                    <span>{starter.title}</span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-1 line-clamp-2 leading-relaxed">
                    {starter.prompt}
                  </p>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, i) => (
            <MessageBubble
              key={i}
              msg={msg}
              isLoading={isLoading}
              isSignedIn={isSignedIn}
              onFixWarnings={handleFixWarnings}
            />
          ))
        )}

        <AnimatePresence>
          {isLoading && <LoadingProgressBubble progress={progress} />}
        </AnimatePresence>
        <div ref={messagesEndRef} />
      </div>

      <ChatComposer
        isLoading={isLoading}
        isSignedIn={isSignedIn}
        isAuthReady={isAuthReady}
        onRequireSignIn={onRequireSignIn}
        onSendMessage={onSendMessage}
      />
    </aside>
  );
}
