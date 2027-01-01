import { z } from 'zod';
import type { SavedSkillDoc, SkillArtifacts } from '../types';

const folderEntrySchema = z.object({
  path: z.string().min(1),
  type: z.enum(['file', 'folder']),
});

const optionalArtifactSchema = z.object({
  filePath: z.string().min(1),
  content: z.string(),
});

const triggerTestSchema = z.object({
  prompt: z.string(),
  shouldTrigger: z.boolean(),
  reason: z.string().optional(),
});

export const skillArtifactsSchema = z.object({
  skillName: z.string().trim().min(1, 'skillName must be a non-empty string'),
  folderStructure: z.array(folderEntrySchema),
  skillMdContent: z.string().min(1, 'skillMdContent must be a non-empty string'),
  optionalArtifacts: z.array(optionalArtifactSchema).default([]),
  samplePromptText: z.string().default(''),
  triggerTests: z.array(triggerTestSchema).default([]),
  evalChecklist: z.array(z.string()).default([]),
  messageToUser: z.string().min(1, 'messageToUser must be a non-empty string'),
});

export function parseSkillArtifacts(rawJson: string): SkillArtifacts {
  const parsed: unknown = JSON.parse(rawJson);
  const data = skillArtifactsSchema.parse(parsed);
  return {
    skillName: data.skillName,
    folderStructure: data.folderStructure,
    skillMdContent: data.skillMdContent,
    optionalArtifacts: data.optionalArtifacts,
    samplePromptText: data.samplePromptText.trim() || 'Please process the following data...',
    triggerTests: data.triggerTests,
    evalChecklist: data.evalChecklist,
    messageToUser: data.messageToUser,
  };
}

function parseSerializedField<T>(
  value: unknown,
  schema: z.ZodType<T>,
  fallback: T,
  fieldName: string
): T {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const raw: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new Error(`Invalid saved skill field "${fieldName}"`);
  }
  return result.data;
}

export function parseSavedSkillDoc(skill: SavedSkillDoc): SkillArtifacts {
  if (!skill || typeof skill !== 'object') {
    throw new Error('Invalid saved skill document');
  }
  return {
    skillName:
      typeof skill.skillName === 'string' && skill.skillName.trim()
        ? skill.skillName.trim()
        : 'agent-skill',
    folderStructure: parseSerializedField(
      skill.folderStructure,
      z.array(folderEntrySchema),
      [],
      'folderStructure'
    ),
    skillMdContent: typeof skill.skillMdContent === 'string' ? skill.skillMdContent : '',
    optionalArtifacts: parseSerializedField(
      skill.optionalArtifacts,
      z.array(optionalArtifactSchema),
      [],
      'optionalArtifacts'
    ),
    samplePromptText: typeof skill.samplePromptText === 'string' ? skill.samplePromptText : '',
    triggerTests: parseSerializedField(
      skill.triggerTests,
      z.array(triggerTestSchema),
      [],
      'triggerTests'
    ),
    evalChecklist: parseSerializedField(
      skill.evalChecklist,
      z.array(z.string()),
      [],
      'evalChecklist'
    ),
    messageToUser: typeof skill.messageToUser === 'string' ? skill.messageToUser : '',
  };
}
