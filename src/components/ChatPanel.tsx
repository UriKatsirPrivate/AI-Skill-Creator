import React, { useState, useRef, useEffect } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { ChatMessage } from '../types';
import { Send, Loader2, Bot, User, AlertTriangle, RotateCcw, Sparkles, Wrench } from 'lucide-react';
import ReactMarkdown, { Components } from 'react-markdown';
import { cn } from '../lib/utils';

interface ChatPanelProps {
  messages: ChatMessage[];
  isLoading: boolean;
  activeSkillName?: string;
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

const LOADING_PHASES = [
  'Structuring skill bundle…',
  'Authoring SKILL.md & artifacts…',
  'Generating trigger tests & eval checklist…',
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

export function ChatPanel({
  messages,
  isLoading,
  activeSkillName,
  onSendMessage,
  onReset,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [loadingPhase, setLoadingPhase] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    messagesEndRef.current?.scrollIntoView({
      behavior: prefersReduced ? 'auto' : 'smooth',
    });
  }, [messages, isLoading]);

  useEffect(() => {
    if (!isLoading) {
      setLoadingPhase(0);
      return;
    }
    const timer = window.setInterval(() => {
      setLoadingPhase((prev) => (prev < LOADING_PHASES.length - 1 ? prev + 1 : prev));
    }, 2200);
    return () => window.clearInterval(timer);
  }, [isLoading]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  const submitPrompt = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isLoading) return;
    onSendMessage(trimmed);
    setInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitPrompt(input);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitPrompt(input);
    }
  };

  const handleFixWarnings = (warnings: string[]) => {
    const formatted = warnings.map((w, idx) => `${idx + 1}. ${w}`).join('\n');
    submitPrompt(`Please fix these validation warnings in the generated skill:\n${formatted}`);
  };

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
            disabled={isLoading}
            aria-label="Start new skill conversation"
            title="Start Over"
            className="p-2 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded-lg transition-colors disabled:opacity-50 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            <RotateCcw size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {messages.length === 0 ? (
          <div className="space-y-4 mt-4">
            <div className="text-center space-y-1.5 px-2">
              <p className="text-sm font-medium text-zinc-200">What repeatable job should your skill handle?</p>
              <p className="text-xs text-zinc-400">
                Describe it in plain language, or pick an example to start:
              </p>
            </div>
            <div className="space-y-2">
              {STARTER_PROMPTS.map((starter) => (
                <button
                  key={starter.title}
                  type="button"
                  disabled={isLoading}
                  onClick={() => submitPrompt(starter.prompt)}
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
            <m.div
              key={i}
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
                          <span>
                            Validation Warnings ({msg.validationWarnings.length})
                          </span>
                        </div>
                        <ul className="list-disc list-inside space-y-1 text-amber-100/90">
                          {msg.validationWarnings.map((warning, idx) => (
                            <li key={idx}>{warning}</li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={() => handleFixWarnings(msg.validationWarnings!)}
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
          ))
        )}

        <AnimatePresence>
          {isLoading && (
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
              <div className="bg-zinc-800/90 border border-zinc-700/50 text-zinc-200 rounded-2xl rounded-tl-sm px-3.5 py-2.5 flex items-center gap-2.5 min-w-[230px]">
                <Loader2
                  size={15}
                  aria-hidden="true"
                  className="text-blue-400 shrink-0 motion-safe:animate-spin"
                />
                <AnimatePresence mode="wait">
                  <m.span
                    key={loadingPhase}
                    initial={{ opacity: 0, y: 3 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -3 }}
                    transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                    className="text-xs text-zinc-300"
                  >
                    {LOADING_PHASES[loadingPhase]}
                  </m.span>
                </AnimatePresence>
              </div>
            </m.div>
          )}
        </AnimatePresence>
        <div ref={messagesEndRef} />
      </div>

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
              disabled={isLoading}
              className="w-full bg-transparent text-zinc-100 placeholder:text-zinc-500 pl-3.5 pr-12 py-2.5 text-sm resize-none focus:outline-none disabled:opacity-50 leading-relaxed max-h-40"
            />
            <button
              type="submit"
              disabled={!input.trim() || isLoading}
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
    </aside>
  );
}
