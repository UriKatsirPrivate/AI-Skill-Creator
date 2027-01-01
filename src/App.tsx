/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { AnimatePresence, LazyMotion, MotionConfig, domMax, m } from 'motion/react';
import NumberFlow from '@number-flow/react';
import { ChatPanel } from './components/ChatPanel';
import { ArtifactsPanel } from './components/ArtifactsPanel';
import {
  ChatMessage,
  ConversationTurn,
  DEFAULT_MODEL,
  GenerationProgress,
  SavedSkillDoc,
  SkillArtifacts,
} from './types';
import { ApiError, generateSkillResponseStream } from './services/geminiService';
import { parseSavedSkillDoc, parseSkillArtifacts } from './lib/skillSchema';
import { validateSkillMd } from './lib/validator';
import {
  LogIn,
  LogOut,
  X,
  Bookmark,
  Trash2,
  AlertTriangle,
  ExternalLink,
  Copy,
  Check,
  MessageSquare,
  Layers,
  Bot,
  Save,
  CheckCircle2,
} from 'lucide-react';
import { auth, db, googleProvider } from './firebase';
import { signInWithPopup, signOut, onAuthStateChanged, User } from 'firebase/auth';
import {
  collection,
  addDoc,
  serverTimestamp,
  query,
  where,
  onSnapshot,
  orderBy,
  deleteDoc,
  doc,
  updateDoc,
} from 'firebase/firestore';
import { cn } from './lib/utils';

const DEFAULT_CHAT_WIDTH = 420;
const MIN_CHAT_WIDTH = 300;

function getMaxChatWidth(): number {
  if (typeof window === 'undefined') return 760;
  return Math.max(MIN_CHAT_WIDTH + 80, Math.min(820, Math.floor(window.innerWidth * 0.65)));
}

function formatUserLabel(user: User): string {
  if (user.displayName) return user.displayName;
  if (!user.email) return 'Signed in';
  const [local, domain] = user.email.split('@');
  if (!domain) return 'Signed in';
  const maskedLocal = local.length <= 2 ? `${local[0] ?? '*'}*` : `${local[0]}***${local.slice(-1)}`;
  return `${maskedLocal}@${domain}`;
}

function useNativeDialog(
  ref: React.RefObject<HTMLDialogElement | null>,
  isOpen: boolean
) {
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }, [ref, isOpen]);

  // Fallback light-dismiss for browsers without <dialog closedby="any"> (e.g., Safari)
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [ref]);
}

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [currentArtifacts, setCurrentArtifacts] = useState<SkillArtifacts | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [savedSkills, setSavedSkills] = useState<SavedSkillDoc[]>([]);
  const [showSavedSkills, setShowSavedSkills] = useState(false);
  const [currentSkillId, setCurrentSkillId] = useState<string | null>(null);
  const selectedModel = DEFAULT_MODEL;
  const [authError, setAuthError] = useState<{ code: string; message: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<'chat' | 'artifacts'>('chat');
  const [chatWidth, setChatWidth] = useState<number>(DEFAULT_CHAT_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'saved-partial' | 'error'>('idle');
  const [generationProgress, setGenerationProgress] = useState<GenerationProgress | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const historyRef = useRef<ConversationTurn[]>([]);
  const generationIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const userRef = useRef<User | null>(null);
  const currentSkillIdRef = useRef<string | null>(null);
  const currentArtifactsRef = useRef<SkillArtifacts | null>(null);
  const prevUidRef = useRef<string | null>(null);
  const savedDialogRef = useRef<HTMLDialogElement>(null);
  const authDialogRef = useRef<HTMLDialogElement>(null);
  const resizeDragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  userRef.current = user;
  currentSkillIdRef.current = currentSkillId;
  currentArtifactsRef.current = currentArtifacts;

  const cancelActiveGeneration = useCallback(() => {
    generationIdRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsLoading(false);
    setGenerationProgress(null);
  }, []);

  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  useEffect(() => {
    const handleWindowResize = () => {
      const maxW = getMaxChatWidth();
      setChatWidth((prev) => Math.min(Math.max(prev, MIN_CHAT_WIDTH), maxW));
    };
    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, []);

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeDragRef.current = { startX: e.clientX, startWidth: chatWidth };
    setIsResizing(true);
  };

  const handleResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeDragRef.current) return;
    const delta = e.clientX - resizeDragRef.current.startX;
    const maxW = getMaxChatWidth();
    const next = Math.min(Math.max(resizeDragRef.current.startWidth + delta, MIN_CHAT_WIDTH), maxW);
    setChatWidth(next);
  };

  const handleResizePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeDragRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    resizeDragRef.current = null;
    setIsResizing(false);
  };

  const handleResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 24;
    const maxW = getMaxChatWidth();
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setChatWidth((prev) => Math.max(MIN_CHAT_WIDTH, prev - step));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setChatWidth((prev) => Math.min(maxW, prev + step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setChatWidth(MIN_CHAT_WIDTH);
    } else if (e.key === 'End') {
      e.preventDefault();
      setChatWidth(maxW);
    } else if (e.key === 'Enter' || e.key === '0') {
      e.preventDefault();
      setChatWidth(DEFAULT_CHAT_WIDTH);
    }
  };

  useNativeDialog(savedDialogRef, showSavedSkills);
  useNativeDialog(authDialogRef, Boolean(authError));

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://skill.genaitools.cloud';
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : 'skill.genaitools.cloud';

  const handleCopy = async (text: string, keyName: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(keyName);
      setTimeout(() => setCopiedKey((prev) => (prev === keyName ? null : prev)), 2000);
    } catch (err) {
      console.error('Clipboard copy failed:', err);
    }
  };

  const handleReset = useCallback(() => {
    cancelActiveGeneration();
    setMessages([]);
    setCurrentArtifacts(null);
    setCurrentSkillId(null);
    setSaveStatus('idle');
    historyRef.current = [];
  }, [cancelActiveGeneration]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      const nextUid = currentUser?.uid ?? null;
      if (prevUidRef.current !== null && prevUidRef.current !== nextUid) {
        handleReset();
      }
      prevUidRef.current = nextUid;
      setUser(currentUser);
      setIsAuthReady(true);
    });
    return () => unsubscribe();
  }, [handleReset]);

  const userUid = user?.uid ?? null;

  useEffect(() => {
    if (isAuthReady && userUid) {
      const q = query(
        collection(db, 'skills'),
        where('uid', '==', userUid),
        orderBy('createdAt', 'desc')
      );

      const unsubscribe = onSnapshot(
        q,
        (snapshot) => {
          const skills: SavedSkillDoc[] = snapshot.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SavedSkillDoc, 'id'>),
          }));
          setSavedSkills(skills);
        },
        (error) => {
          console.error('Firestore Error: ', error);
        }
      );

      return () => unsubscribe();
    } else {
      setSavedSkills([]);
    }
  }, [isAuthReady, userUid]);

  const handleLogin = useCallback(async () => {
    try {
      setAuthError(null);
      await signInWithPopup(auth, googleProvider);
    } catch (error: unknown) {
      console.error('Login error confirmed:', error);
      const errObj = error as { code?: string; message?: string };
      setAuthError({
        code: typeof errObj?.code === 'string' ? errObj.code : 'unknown',
        message: typeof errObj?.message === 'string' ? errObj.message : 'An unknown authentication error occurred.',
      });
    }
  }, []);

  const handleLogout = async () => {
    cancelActiveGeneration();
    try {
      await signOut(auth);
      handleReset();
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  const writeSkillPayload = useCallback(
    async (
      payload: Record<string, unknown>,
      targetUser: User,
      targetSkillId: string | null,
      effectiveGenerationId: number
    ) => {
      if (targetSkillId) {
        await updateDoc(doc(db, 'skills', targetSkillId), payload);
      } else {
        const docRef = await addDoc(collection(db, 'skills'), {
          ...payload,
          uid: targetUser.uid,
          createdAt: serverTimestamp(),
        });
        if (generationIdRef.current === effectiveGenerationId) {
          setCurrentSkillId(docRef.id);
        }
      }
    },
    []
  );

  const saveSkillToFirestore = useCallback(
    async (
      newArtifacts: SkillArtifacts,
      targetUser: User | null = userRef.current,
      targetSkillId: string | null = currentSkillIdRef.current,
      expectedGenerationId?: number
    ) => {
      if (!targetUser) return;
      const effectiveGenerationId = expectedGenerationId ?? generationIdRef.current;
      if (generationIdRef.current !== effectiveGenerationId) {
        return;
      }
      setSaveStatus('saving');

      const baseData = {
        skillName: newArtifacts.skillName,
        folderStructure: JSON.stringify(newArtifacts.folderStructure),
        skillMdContent: newArtifacts.skillMdContent,
        optionalArtifacts: JSON.stringify(newArtifacts.optionalArtifacts),
        samplePromptText: newArtifacts.samplePromptText,
        messageToUser: newArtifacts.messageToUser,
      };

      const fullData = {
        ...baseData,
        triggerTests: JSON.stringify(newArtifacts.triggerTests),
        evalChecklist: JSON.stringify(newArtifacts.evalChecklist),
      };

      const isStillCurrent = () => generationIdRef.current === effectiveGenerationId;

      try {
        await writeSkillPayload(fullData, targetUser, targetSkillId, effectiveGenerationId);
        if (isStillCurrent()) setSaveStatus('saved');
      } catch (error: unknown) {
        const errObj = error as { code?: string; message?: string };
        // Fallback: if live firestore.rules have not been deployed yet with triggerTests/evalChecklist,
        // save the base skill fields so the user's work is not lost.
        if (errObj?.code === 'permission-denied' || String(errObj?.message).includes('permission')) {
          try {
            await writeSkillPayload(baseData, targetUser, targetSkillId, effectiveGenerationId);
            console.warn(
              'Firestore rejected triggerTests/evalChecklist; saved base skill fields instead. Publish updated firestore.rules to persist evals.'
            );
            if (isStillCurrent()) setSaveStatus('saved-partial');
            return;
          } catch (fallbackError) {
            console.error('Fallback Firestore save failed:', fallbackError);
          }
        } else {
          console.error('Error saving skill to Firestore:', error);
        }
        if (isStillCurrent()) setSaveStatus('error');
      }
    },
    [writeSkillPayload]
  );

  const handleSendMessage = useCallback(
    async (text: string) => {
      const activeUser = userRef.current;
      if (!activeUser) {
        await handleLogin();
        return;
      }

      const activeSkillId = currentSkillIdRef.current;
      const activeArtifacts = currentArtifactsRef.current;

      cancelActiveGeneration();
      const requestId = generationIdRef.current;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      // Build requestHistory locally so failed follow-up turns never pollute historyRef
      const requestHistory: ConversationTurn[] =
        historyRef.current.length === 0 && activeArtifacts
          ? [
              {
                role: 'user',
                parts: [
                  {
                    text: `Load the skill "${activeArtifacts.skillName}" and use it as context for further modifications.`,
                  },
                ],
              },
              { role: 'model', parts: [{ text: JSON.stringify(activeArtifacts) }] },
            ]
          : [...historyRef.current];

      setMessages((prev) => [...prev, { role: 'user', text }]);
      setIsLoading(true);
      const startedAt = Date.now();
      setGenerationProgress({
        activeStage: 'connecting',
        completedStages: [],
        detail: 'Sending request to Vertex AI…',
        artifactFiles: [],
        streamedChars: 0,
        startedAt,
      });

      try {
        const idToken = await activeUser.getIdToken();
        if (generationIdRef.current !== requestId) return;

        const jsonText = await generateSkillResponseStream(
          selectedModel,
          requestHistory,
          text,
          (payload) => {
            if (generationIdRef.current !== requestId) return;
            setGenerationProgress((prev) => ({
              ...payload,
              startedAt: prev?.startedAt ?? startedAt,
            }));
          },
          { idToken, signal: controller.signal }
        );

        if (generationIdRef.current !== requestId) return;

        if (jsonText && jsonText.trim()) {
          try {
            setGenerationProgress((prev) => ({
              activeStage: 'validating',
              completedStages: Array.from(
                new Set([
                  ...(prev?.completedStages ?? []),
                  'thinking',
                  'structure',
                  'skill_md',
                  'artifacts',
                  'evals',
                  'summary',
                ])
              ),
              detail: 'Validating SKILL.md spec, links & security…',
              skillName: prev?.skillName,
              artifactFiles: prev?.artifactFiles ?? [],
              streamedChars: jsonText.length,
              startedAt: prev?.startedAt ?? startedAt,
            }));

            const artifacts = parseSkillArtifacts(jsonText);

            const warnings = validateSkillMd(
              artifacts.skillMdContent,
              artifacts.skillName,
              artifacts.optionalArtifacts
            );

            if (generationIdRef.current !== requestId) return;

            // Commit artifacts, history, and chat message synchronously together before persistence
            setCurrentArtifacts(artifacts);
            historyRef.current = [
              ...requestHistory,
              { role: 'user', parts: [{ text }] },
              { role: 'model', parts: [{ text: jsonText }] },
            ];
            setMessages((prev) => [
              ...prev,
              {
                role: 'model',
                text: artifacts.messageToUser,
                artifacts,
                validationWarnings: warnings.length > 0 ? warnings : undefined,
              },
            ]);

            setGenerationProgress((prev) => ({
              activeStage: 'saving',
              completedStages: Array.from(new Set([...(prev?.completedStages ?? []), 'validating'])),
              detail: 'Saving skill to Firestore…',
              skillName: artifacts.skillName,
              artifactFiles: prev?.artifactFiles ?? [],
              streamedChars: jsonText.length,
              startedAt: prev?.startedAt ?? startedAt,
            }));
            await saveSkillToFirestore(artifacts, activeUser, activeSkillId, requestId);
          } catch (parseError) {
            if (generationIdRef.current !== requestId) return;
            console.error('Failed to parse or validate JSON response:', parseError);
            setMessages((prev) => [
              ...prev,
              {
                role: 'model',
                text: 'I encountered an error generating the structured artifacts. Please try again or rephrase your request.',
              },
            ]);
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              role: 'model',
              text: 'The AI returned an empty response (it may have been filtered). Please rephrase your request and try again.',
            },
          ]);
        }
      } catch (error: unknown) {
        if (
          generationIdRef.current !== requestId ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return;
        }

        console.error('API Error:', error);

        let errorMessage = `Sorry, there was an error communicating with the AI: ${
          error instanceof Error ? error.message : 'Unknown error'
        }. Please try again.`;

        if (error instanceof ApiError) {
          if (error.code === 'RATE_LIMITED' || error.status === 429) {
            errorMessage =
              'Rate limit or Gemini API quota exceeded. Please wait a moment and try again, or check your quota and billing settings.';
          } else if (error.code === 'AUTH_ERROR') {
            errorMessage =
              'The server\'s Google Cloud credentials don\'t have access to Vertex AI. Ensure the deployed service account has the "Vertex AI User" (roles/aiplatform.user) role and that the Vertex AI API is enabled on the project.';
          } else if (error.code === 'UNAUTHENTICATED' || error.status === 401) {
            errorMessage = 'Your sign-in session expired or is missing. Please sign in again and retry.';
          } else if (error.code === 'EMPTY_RESPONSE') {
            errorMessage =
              'The AI returned an empty response (it may have been filtered). Please rephrase your request and try again.';
          }
        }

        setMessages((prev) => [
          ...prev,
          {
            role: 'model',
            text: errorMessage,
          },
        ]);
      } finally {
        if (generationIdRef.current === requestId) {
          abortControllerRef.current = null;
          setIsLoading(false);
          setGenerationProgress(null);
        }
      }
    },
    [cancelActiveGeneration, handleLogin, saveSkillToFirestore, selectedModel]
  );

  const handleDeleteSkill = async (skillId: string) => {
    try {
      await deleteDoc(doc(db, 'skills', skillId));
      if (currentSkillIdRef.current === skillId) {
        cancelActiveGeneration();
        setCurrentSkillId(null);
        setSaveStatus('idle');
      }
    } catch (error) {
      console.error('Error deleting skill:', error);
    }
  };

  const handleLoadSkill = (skill: SavedSkillDoc) => {
    let loadedArtifacts: SkillArtifacts;
    try {
      loadedArtifacts = parseSavedSkillDoc(skill);
    } catch (error) {
      console.error('Error loading skill:', error);
      setLoadError(`Could not load "${skill.skillName || 'this skill'}" because its stored data is malformed.`);
      return;
    }

    setLoadError(null);
    cancelActiveGeneration();
    setCurrentArtifacts(loadedArtifacts);
    setCurrentSkillId(skill.id);
    setSaveStatus('saved');
    setMessages([
      {
        role: 'model',
        text: `Loaded saved skill \`${loadedArtifacts.skillName}\`\n\n---\n\n${loadedArtifacts.messageToUser}`,
        artifacts: loadedArtifacts,
      },
    ]);
    historyRef.current = [];
    setShowSavedSkills(false);
  };

  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}>
      <LazyMotion features={domMax} strict>
        <div className="flex flex-col h-screen w-full bg-zinc-950 text-zinc-100 overflow-hidden font-sans">
          <header className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 bg-zinc-900 border-b border-zinc-800 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <Bot size={20} aria-hidden="true" className="text-blue-400 shrink-0" />
              <h1 className="text-base sm:text-lg font-semibold tracking-tight truncate">AI Skill Creator</h1>
              {user && (
                <button
                  type="button"
                  onClick={() => setShowSavedSkills(true)}
                  className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-md transition-colors ml-1 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                >
                  <Bookmark size={14} aria-hidden="true" className="text-blue-400" />
                  <NumberFlow value={savedSkills.length} />
                  <span>saved</span>
                </button>
              )}
              {user && currentArtifacts && (
                saveStatus === 'saved' || saveStatus === 'saved-partial' ? (
                  <span className="hidden sm:inline-flex items-center gap-1 text-xs text-emerald-400">
                    <CheckCircle2 size={13} aria-hidden="true" />
                    <span>Saved</span>
                  </span>
                ) : saveStatus === 'saving' ? (
                  <span className="hidden sm:inline-flex items-center gap-1 text-xs text-zinc-400">
                    <span>Saving…</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => saveSkillToFirestore(currentArtifacts)}
                    className={cn(
                      'inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400',
                      saveStatus === 'error'
                        ? 'bg-red-950/70 hover:bg-red-900/70 text-red-200 border border-red-800/70'
                        : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                    )}
                  >
                    <Save size={13} aria-hidden="true" />
                    <span>{saveStatus === 'error' ? 'Retry Save' : 'Save'}</span>
                  </button>
                )
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden sm:flex items-center gap-2">
                <span className="text-xs text-zinc-400 uppercase font-semibold tracking-wider">
                  Model
                </span>
                <span className="bg-zinc-800/80 border border-zinc-700/80 text-zinc-200 text-xs font-medium rounded-md px-2.5 py-1.5">
                  Gemini Helium
                </span>
              </div>
              {user ? (
                <div className="flex items-center gap-2 sm:gap-3">
                  <span className="hidden md:inline text-sm text-zinc-400">{formatUserLabel(user)}</span>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-zinc-300 hover:text-white hover:bg-zinc-800 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                  >
                    <LogOut size={16} aria-hidden="true" />
                    <span className="hidden sm:inline">Sign Out</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleLogin}
                  className="flex items-center gap-2 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                >
                  <LogIn size={16} aria-hidden="true" />
                  <span>Sign In</span>
                </button>
              )}
            </div>
          </header>

          {/* Mobile pane switcher (visible below md breakpoint) */}
          <nav
            aria-label="Workspace view"
            className="flex md:hidden border-b border-zinc-800 bg-zinc-900/70 p-1.5 gap-1 shrink-0"
          >
            <button
              type="button"
              onClick={() => setMobilePane('chat')}
              aria-current={mobilePane === 'chat' ? 'page' : undefined}
              className={cn(
                'flex-1 flex items-center justify-center gap-2 py-2 rounded-md text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-400',
                mobilePane === 'chat' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <MessageSquare size={14} aria-hidden="true" />
              <span>Chat</span>
            </button>
            <button
              type="button"
              onClick={() => setMobilePane('artifacts')}
              aria-current={mobilePane === 'artifacts' ? 'page' : undefined}
              className={cn(
                'flex-1 flex items-center justify-center gap-2 py-2 rounded-md text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-400',
                mobilePane === 'artifacts' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <Layers size={14} aria-hidden="true" />
              <span>Artifacts</span>
              {currentArtifacts && (
                <span className="w-1.5 h-1.5 rounded-full bg-blue-400" aria-hidden="true" />
              )}
            </button>
          </nav>

          <div className={cn('flex flex-1 overflow-hidden', isResizing && 'select-none cursor-col-resize')}>
            <div
              style={{ '--chat-width': `${chatWidth}px` } as React.CSSProperties}
              className={cn(
                'h-full w-full md:w-[var(--chat-width)] md:shrink-0 md:flex',
                mobilePane === 'chat' ? 'flex' : 'hidden'
              )}
            >
              <ChatPanel
                messages={messages}
                isLoading={isLoading}
                progress={generationProgress}
                activeSkillName={currentArtifacts?.skillName}
                isSignedIn={Boolean(user)}
                isAuthReady={isAuthReady}
                onRequireSignIn={handleLogin}
                onSendMessage={handleSendMessage}
                onReset={handleReset}
              />
            </div>

            {/* Desktop drag-to-resize separator */}
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label="Resize chat panel"
              aria-valuemin={MIN_CHAT_WIDTH}
              aria-valuemax={getMaxChatWidth()}
              aria-valuenow={chatWidth}
              title="Drag to resize chat pane (double-click to reset)"
              onPointerDown={handleResizePointerDown}
              onPointerMove={handleResizePointerMove}
              onPointerUp={handleResizePointerEnd}
              onPointerCancel={handleResizePointerEnd}
              onDoubleClick={() => setChatWidth(DEFAULT_CHAT_WIDTH)}
              onKeyDown={handleResizeKeyDown}
              className={cn(
                'hidden md:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-zinc-950 hover:bg-blue-500/20 transition-colors select-none touch-none group focus-visible:outline-2 focus-visible:outline-blue-400',
                isResizing && 'bg-blue-500/25'
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'w-px h-full bg-zinc-800 group-hover:bg-blue-400 transition-colors',
                  isResizing && 'w-0.5 bg-blue-400'
                )}
              />
            </div>

            <div className={cn('h-full flex-1 min-w-0 md:flex', mobilePane === 'artifacts' ? 'flex' : 'hidden')}>
              <ArtifactsPanel artifacts={currentArtifacts} model={selectedModel} />
            </div>
          </div>

          {/* Native modal <dialog>: Saved Skills */}
          <dialog
            ref={savedDialogRef}
            aria-labelledby="saved-skills-title"
            onClose={() => {
              setShowSavedSkills(false);
              setLoadError(null);
            }}
            className="app-dialog"
            {...({ closedby: 'any' } as Record<string, string>)}
          >
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-h-[80vh] flex flex-col shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between p-4 border-b border-zinc-800 shrink-0">
                <h1 id="saved-skills-title" className="text-base font-semibold flex items-center gap-2 text-zinc-100">
                  <Bookmark size={18} aria-hidden="true" className="text-blue-400" />
                  Saved Skills
                </h1>
                <button
                  type="button"
                  onClick={() => savedDialogRef.current?.close()}
                  aria-label="Close saved skills dialog"
                  className="text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors p-1.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-4">
                {loadError && (
                  <div
                    role="alert"
                    className="mb-3 px-3 py-2 rounded-md bg-red-950/60 border border-red-800/70 text-xs text-red-200 flex items-center justify-between gap-2"
                  >
                    <span>{loadError}</span>
                    <button
                      type="button"
                      onClick={() => setLoadError(null)}
                      className="text-red-300 hover:text-white underline shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                )}
                {savedSkills.length === 0 ? (
                  <p className="text-zinc-500 text-sm text-center py-8">No saved skills found.</p>
                ) : (
                  <ul className="space-y-2.5">
                    <AnimatePresence initial={false}>
                      {savedSkills.map((skill) => (
                        <m.li
                          key={skill.id}
                          layout
                          initial={{ opacity: 0, y: 4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, scale: 0.98 }}
                          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                          className="flex items-center justify-between gap-3 p-3.5 bg-zinc-950/60 border border-zinc-800/80 rounded-lg hover:border-zinc-700 transition-colors"
                        >
                          <div className="min-w-0">
                            <h2 className="font-medium text-sm text-zinc-100 font-mono truncate">{skill.skillName}</h2>
                            <p className="text-xs text-zinc-500 mt-0.5 tabular-nums">
                              {skill.createdAt?.toDate
                                ? new Date(skill.createdAt.toDate()).toLocaleString()
                                : 'Recently saved'}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleLoadSkill(skill)}
                              className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                            >
                              Load Skill
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteSkill(skill.id)}
                              aria-label={`Delete saved skill ${skill.skillName}`}
                              className="p-2 text-zinc-400 hover:text-red-400 hover:bg-red-400/10 rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </button>
                          </div>
                        </m.li>
                      ))}
                    </AnimatePresence>
                  </ul>
                )}
              </div>
            </div>
          </dialog>

          {/* Native modal <dialog>: Firebase Auth Help */}
          <dialog
            ref={authDialogRef}
            aria-labelledby="auth-help-title"
            onClose={() => setAuthError(null)}
            className="app-dialog"
            {...({ closedby: 'any' } as Record<string, string>)}
          >
            {authError && (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl w-full max-h-[80vh] flex flex-col shadow-2xl overflow-hidden">
                <div className="flex items-center justify-between p-4 border-b border-zinc-800 bg-red-950/20 shrink-0">
                  <div className="flex items-center gap-2.5 text-red-400">
                    <AlertTriangle size={20} aria-hidden="true" />
                    <h1 id="auth-help-title" className="text-base font-semibold">
                      Firebase Authentication Help
                    </h1>
                  </div>
                  <button
                    type="button"
                    onClick={() => authDialogRef.current?.close()}
                    aria-label="Close authentication help dialog"
                    className="text-zinc-400 hover:text-white transition-colors p-1.5 rounded-md hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>

                <div className="p-5 space-y-5 overflow-y-auto">
                  <div>
                    <p className="text-sm text-zinc-300">
                      Firebase returned an error during Google Sign-In. Ensure your current origin is allowlisted under both GCP API Key Website Restrictions and Firebase Authorized Domains:
                    </p>
                    <div className="mt-3 p-3 bg-zinc-950 rounded-lg border border-zinc-800 text-xs font-mono text-zinc-400 break-all">
                      <span className="text-red-400 font-semibold uppercase">Error ({authError.code}):</span>{' '}
                      {authError.message}
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <h2 className="text-sm font-semibold text-zinc-200 flex items-center gap-2">
                      <span className="flex items-center justify-center w-5 h-5 rounded-full bg-blue-600/20 text-blue-400 text-xs font-bold tabular-nums">
                        1
                      </span>
                      GCP API Key HTTP Referrer
                    </h2>
                    <div className="pl-7 space-y-2 text-xs text-zinc-400">
                      <p>
                        In{' '}
                        <a
                          href="https://console.cloud.google.com/apis/credentials"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-400 hover:underline inline-flex items-center gap-1"
                        >
                          GCP Credentials Console <ExternalLink size={11} aria-hidden="true" />
                        </a>
                        , allow this referrer on your browser API key:
                      </p>
                      <div className="flex items-center justify-between gap-2 p-2.5 bg-zinc-950 rounded border border-zinc-800 font-mono text-zinc-300">
                        <span className="truncate">{`${currentOrigin}/*`}</span>
                        <button
                          type="button"
                          onClick={() => handleCopy(`${currentOrigin}/*`, 'origin_ref')}
                          aria-label="Copy HTTP referrer URL"
                          className="text-blue-400 hover:text-blue-300 flex items-center gap-1 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 rounded"
                        >
                          {copiedKey === 'origin_ref' ? (
                            <Check size={14} aria-hidden="true" className="text-green-400" />
                          ) : (
                            <Copy size={14} aria-hidden="true" />
                          )}
                          <span>{copiedKey === 'origin_ref' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <h2 className="text-sm font-semibold text-zinc-200 flex items-center gap-2">
                      <span className="flex items-center justify-center w-5 h-5 rounded-full bg-blue-600/20 text-blue-400 text-xs font-bold tabular-nums">
                        2
                      </span>
                      Firebase Auth Authorized Domain
                    </h2>
                    <div className="pl-7 space-y-2 text-xs text-zinc-400">
                      <p>
                        In{' '}
                        <a
                          href="https://console.firebase.google.com/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-400 hover:underline inline-flex items-center gap-1"
                        >
                          Firebase Console → Authentication → Settings <ExternalLink size={11} aria-hidden="true" />
                        </a>
                        , add this authorized domain:
                      </p>
                      <div className="flex items-center justify-between gap-2 p-2.5 bg-zinc-950 rounded border border-zinc-800 font-mono text-zinc-300">
                        <span className="truncate">{currentHost}</span>
                        <button
                          type="button"
                          onClick={() => handleCopy(currentHost, 'origin_host')}
                          aria-label="Copy authorized domain"
                          className="text-blue-400 hover:text-blue-300 flex items-center gap-1 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 rounded"
                        >
                          {copiedKey === 'origin_host' ? (
                            <Check size={14} aria-hidden="true" className="text-green-400" />
                          ) : (
                            <Copy size={14} aria-hidden="true" />
                          )}
                          <span>{copiedKey === 'origin_host' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="p-4 border-t border-zinc-800 bg-zinc-950 flex justify-end shrink-0">
                  <button
                    type="button"
                    onClick={() => authDialogRef.current?.close()}
                    className="px-4 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-sm font-medium rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                  >
                    Close
                  </button>
                </div>
              </div>
            )}
          </dialog>
        </div>
      </LazyMotion>
    </MotionConfig>
  );
}
