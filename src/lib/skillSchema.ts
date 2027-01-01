import { z } from 'zod';
import type { SkillArtifacts } from '../types';

export const skillArtifactsSchema = z.object({
  skillName: z.string().trim().min(1, 'skillName must be a non-empty string'),
  folderStructure: z.array(
    z.object({
      path: z.string().min(1),
      type: z.enum(['file', 'folder']),
    })
  ),
  skillMdContent: z.string().min(1, 'skillMdContent must be a non-empty string'),
  optionalArtifacts: z
    .array(
      z.object({
        filePath: z.string().min(1),
        content: z.string(),
      })
    )
    .default([]),
  samplePromptText: z.string().default(''),
  triggerTests: z
    .array(
      z.object({
        prompt: z.string(),
        shouldTrigger: z.boolean(),
        reason: z.string().optional(),
      })
    )
    .default([]),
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
