import type { GenerationStageId } from '../types';

export interface ParsedStreamProgress {
  activeStage: GenerationStageId | null;
  completedStages: GenerationStageId[];
  detail: string;
  skillName?: string;
  artifactFiles: string[];
}

const KEY_TO_STAGE: Record<string, { stage: GenerationStageId; detail: string }> = {
  skillName: { stage: 'structure', detail: 'Naming skill & designing folder structure…' },
  folderStructure: { stage: 'structure', detail: 'Designing folder structure…' },
  skillMdContent: { stage: 'skill_md', detail: 'Authoring SKILL.md instructions…' },
  optionalArtifacts: { stage: 'artifacts', detail: 'Generating scripts, references & assets…' },
  samplePromptText: { stage: 'evals', detail: 'Drafting realistic sample prompt…' },
  triggerTests: { stage: 'evals', detail: 'Creating positive & near-miss trigger tests…' },
  evalChecklist: { stage: 'evals', detail: 'Writing compliance evaluation checklist…' },
  messageToUser: { stage: 'summary', detail: 'Summarizing generated skill…' },
};

/**
 * Incrementally inspects partial structured JSON from Gemini without relying on regexes
 * that could falsely match words inside SKILL.md string content.
 */
export function inspectPartialSkillJson(partialJson: string): ParsedStreamProgress {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  let expectingKey = false;
  let lastKeyAtDepth1: string | null = null;
  let lastKeyAtDepth2: string | null = null;
  let currentTopKey: string | null = null;

  const seenTopKeys: string[] = [];
  let skillName: string | undefined;
  const artifactFiles: string[] = [];

  for (let i = 0; i < partialJson.length; i++) {
    const ch = partialJson[i];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        const rawStr = partialJson.slice(stringStart + 1, i);

        // Look ahead past whitespace for ':' to tell keys from values
        let k = i + 1;
        while (k < partialJson.length && /\s/.test(partialJson[k])) k++;
        const isKey = partialJson[k] === ':';

        if (depth === 1 && isKey) {
          currentTopKey = rawStr;
          lastKeyAtDepth1 = rawStr;
          if (!seenTopKeys.includes(rawStr)) {
            seenTopKeys.push(rawStr);
          }
        } else if (depth === 1 && !isKey && lastKeyAtDepth1 === 'skillName') {
          try {
            skillName = JSON.parse(`"${rawStr}"`);
          } catch {
            skillName = rawStr;
          }
          lastKeyAtDepth1 = null;
        } else if (depth === 2 && currentTopKey === 'optionalArtifacts') {
          if (isKey) {
            lastKeyAtDepth2 = rawStr;
          } else if (lastKeyAtDepth2 === 'filePath') {
            let decoded = rawStr;
            try {
              decoded = JSON.parse(`"${rawStr}"`);
            } catch {
              // ignore partial escape
            }
            if (decoded && !artifactFiles.includes(decoded)) {
              artifactFiles.push(decoded);
            }
            lastKeyAtDepth2 = null;
          }
        }
        expectingKey = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      stringStart = i;
      continue;
    }

    if (ch === '{') {
      depth++;
      expectingKey = true;
      if (depth === 2) lastKeyAtDepth2 = null;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 1) lastKeyAtDepth2 = null;
    } else if (ch === ',' && depth === 1) {
      expectingKey = true;
      lastKeyAtDepth1 = null;
    } else if (expectingKey && ch === ':') {
      expectingKey = false;
    }
  }

  if (seenTopKeys.length === 0) {
    return {
      activeStage: null,
      completedStages: [],
      detail: '',
      skillName,
      artifactFiles,
    };
  }

  const stageOrder: GenerationStageId[] = [];
  for (const key of seenTopKeys) {
    const mapped = KEY_TO_STAGE[key];
    if (mapped && !stageOrder.includes(mapped.stage)) {
      stageOrder.push(mapped.stage);
    }
  }

  const latestKey = seenTopKeys[seenTopKeys.length - 1];
  const latestInfo = KEY_TO_STAGE[latestKey];
  const activeStage = latestInfo?.stage ?? stageOrder[stageOrder.length - 1] ?? null;
  const completedStages = stageOrder.filter((s) => s !== activeStage);

  let detail = latestInfo?.detail ?? 'Generating skill artifacts…';
  if (activeStage === 'structure' && skillName) {
    detail = `Designing folder structure for ${skillName}…`;
  } else if (activeStage === 'artifacts' && artifactFiles.length > 0) {
    const latestFile = artifactFiles[artifactFiles.length - 1];
    detail = `Writing ${latestFile}…`;
  }

  return {
    activeStage,
    completedStages,
    detail,
    skillName,
    artifactFiles,
  };
}

export function extractThoughtPreview(accumulatedThought: string): string | undefined {
  const trimmed = accumulatedThought.trim();
  if (!trimmed) return undefined;

  // Prefer the latest markdown bold heading (Gemini thought summaries commonly use **Heading**)
  const headings = [...trimmed.matchAll(/\*\*([^*\n]{4,90})\*\*/g)];
  if (headings.length > 0) {
    return headings[headings.length - 1][1].trim();
  }

  // Fallback: last non-empty line, clipped cleanly
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#>*-\s]+/, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return undefined;
  const last = lines[lines.length - 1];
  return last.length > 110 ? `${last.slice(0, 107)}…` : last;
}
