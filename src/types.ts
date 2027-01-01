export const ALLOWED_MODELS = ['gemini-helium'] as const;
export type AllowedModel = (typeof ALLOWED_MODELS)[number];
export const DEFAULT_MODEL: AllowedModel = 'gemini-helium';

export type ApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'INVALID_REQUEST'
  | 'RATE_LIMITED'
  | 'AUTH_ERROR'
  | 'EMPTY_RESPONSE'
  | 'INTERNAL_ERROR';

export interface ConversationTurn {
  role: 'user' | 'model';
  parts: { text: string }[];
}

export interface FolderEntry {
  path: string;
  type: 'file' | 'folder';
}

export interface OptionalArtifact {
  filePath: string;
  content: string;
}

export interface TriggerTestCase {
  prompt: string;
  shouldTrigger: boolean;
  reason?: string;
}

export interface SkillArtifacts {
  skillName: string;
  folderStructure: FolderEntry[];
  skillMdContent: string;
  optionalArtifacts: OptionalArtifact[];
  samplePromptText: string;
  triggerTests: TriggerTestCase[];
  evalChecklist: string[];
  messageToUser: string;
}

export interface SavedSkillDoc {
  id: string;
  uid?: string;
  skillName: string;
  folderStructure?: string | FolderEntry[];
  skillMdContent?: string;
  optionalArtifacts?: string | OptionalArtifact[];
  samplePromptText?: string;
  triggerTests?: string | TriggerTestCase[];
  evalChecklist?: string | string[];
  messageToUser?: string;
  createdAt?: { toDate?: () => Date };
}

export interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  artifacts?: SkillArtifacts;
  validationWarnings?: string[];
}

export type GenerationStageId =
  | 'connecting'
  | 'thinking'
  | 'structure'
  | 'skill_md'
  | 'artifacts'
  | 'evals'
  | 'summary'
  | 'validating'
  | 'saving';

export interface GenerationProgress {
  activeStage: GenerationStageId;
  completedStages: GenerationStageId[];
  detail: string;
  thoughtPreview?: string;
  skillName?: string;
  artifactFiles: string[];
  streamedChars: number;
  startedAt: number;
}
