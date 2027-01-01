import yaml from 'js-yaml';
import type { OptionalArtifact } from '../types';

export const PORTABLE_FRONTMATTER_KEYS = new Set([
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
]);

const BUILTIN_SKILL_COLLISIONS = new Set([
  'code-review',
  'help',
  'init',
  'compact',
  'clear',
  'doctor',
  'skills',
]);

const SECRET_PATTERNS: { label: string; regex: RegExp }[] = [
  { label: 'API key (sk-...)', regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { label: 'Google API key (AIza...)', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'GitHub token (ghp_...)', regex: /\bghp_[A-Za-z0-9]{30,}\b/ },
  { label: 'Private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

const RAW_SHELL_COMMANDS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'fish',
  'cmd',
  'powershell',
  'pwsh',
  'eval',
  'exec',
]);

const NETWORK_OR_WRAPPER_COMMANDS = new Set(['curl', 'wget', 'xargs', 'env']);

const SCRIPTING_INTERPRETERS = new Set(['python', 'python3', 'node', 'perl', 'ruby', 'php']);

const INLINE_EXEC_FLAG_REGEX = /(?:^|\s)(?:-[a-zA-Z]*[cer]|--eval)(?:\s|=|$)/;
const SHELL_CHAIN_METACHARS = /(?:;|&&|\|\||\||`|\$\()/;
const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const MAX_FRONTMATTER_BYTES = 16_384;
const MAX_YAML_ANCHORS_OR_ALIASES = 20;

export interface SkillStats {
  bodyLines: number;
  totalLines: number;
  approxTokens: number;
  status: 'ok' | 'near' | 'over';
}

export function computeSkillStats(content: string): SkillStats {
  if (!content) {
    return { bodyLines: 0, totalLines: 0, approxTokens: 0, status: 'ok' };
  }
  const match = content.match(FRONTMATTER_REGEX);
  const body = match ? content.slice(match[0].length) : content;
  const bodyLines = body.trim() ? body.trim().split(/\r?\n/).length : 0;
  const totalLines = content.split(/\r?\n/).length;
  const approxTokens = Math.ceil(content.length / 4);
  const status: SkillStats['status'] =
    bodyLines > 500 || approxTokens > 5000
      ? 'over'
      : bodyLines > 350 || approxTokens > 3500
        ? 'near'
        : 'ok';
  return { bodyLines, totalLines, approxTokens, status };
}

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, '');
}

interface ParsedToolEntry {
  raw: string;
  unbalanced: boolean;
}

/**
 * Parses string or array `allowed-tools` entries while tracking parenthesis depth
 * so nested parentheses inside `Bash(...)` (e.g. `%(refname)` or `$(...)`) are not truncated.
 */
function extractAllowedToolEntries(allowedTools: unknown): ParsedToolEntry[] {
  const entries: ParsedToolEntry[] = [];

  if (Array.isArray(allowedTools)) {
    for (const item of allowedTools) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed) continue;
      let depth = 0;
      let unbalanced = false;
      for (const ch of trimmed) {
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth < 0) unbalanced = true;
        }
      }
      if (depth !== 0) unbalanced = true;
      entries.push({ raw: trimmed, unbalanced });
    }
    return entries;
  }

  if (typeof allowedTools !== 'string') return entries;

  const src = allowedTools;
  const len = src.length;
  let i = 0;

  while (i < len) {
    // Skip whitespace and commas between tool specs
    while (i < len && /[\s,]/.test(src[i])) i++;
    if (i >= len) break;

    const start = i;
    // Read tool identifier
    while (i < len && /[A-Za-z0-9_-]/.test(src[i])) i++;
    if (i === start) {
      i++;
      continue;
    }

    let unbalanced = false;
    if (i < len && src[i] === '(') {
      let depth = 0;
      while (i < len) {
        if (src[i] === '(') depth++;
        else if (src[i] === ')') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      if (depth !== 0) {
        unbalanced = true;
      }
    }

    entries.push({ raw: src.slice(start, i).trim(), unbalanced });
  }

  return entries;
}

export function hasUnscopedBash(allowedTools: unknown): boolean {
  const entries = extractAllowedToolEntries(allowedTools);

  return entries.some(({ raw, unbalanced }) => {
    if (/^Bash$/i.test(raw)) return true;

    // Fail closed on any unbalanced Bash(...) rule
    if (unbalanced && /^Bash\(/i.test(raw)) return true;

    const match = /^Bash\(([\s\S]*)\)$/i.exec(raw);
    if (!match) return false;

    const inner = match[1].trim();
    if (!inner || inner === '*' || inner === ':*') return true;
    if (/^\*(?:\s|$)/.test(inner)) return true;
    if (SHELL_CHAIN_METACHARS.test(inner)) return true;

    // Extract leading command token (strip optional path prefix like /bin/sh or trailing :*)
    const firstToken = inner.split(/[\s:]+/)[0]?.replace(/^.*\//, '').toLowerCase() ?? '';

    if (RAW_SHELL_COMMANDS.has(firstToken)) return true;
    if (NETWORK_OR_WRAPPER_COMMANDS.has(firstToken)) return true;

    if (SCRIPTING_INTERPRETERS.has(firstToken)) {
      if (
        inner.includes('*') ||
        inner.toLowerCase() === firstToken ||
        /^[^ ]+:\*$/.test(inner) ||
        INLINE_EXEC_FLAG_REGEX.test(inner.slice(firstToken.length))
      ) {
        return true;
      }
    }

    return false;
  });
}

function normalizeRelativePath(filePath: string, expectedName: string): string {
  const cleaned = filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const prefix = `${expectedName}/`;
  return cleaned.startsWith(prefix) ? cleaned.slice(prefix.length) : cleaned;
}

export function validateSkillMd(
  content: string,
  expectedName: string,
  optionalArtifacts: OptionalArtifact[] = []
): string[] {
  const errors: string[] = [];

  // Check for frontmatter block (supports LF and CRLF)
  const match = content.match(FRONTMATTER_REGEX);
  if (!match) {
    return ["Missing or malformed YAML frontmatter. It must start on line 1 and be bounded by '---'."];
  }

  const yamlString = match[1];
  if (yamlString.length > MAX_FRONTMATTER_BYTES) {
    return [`YAML frontmatter exceeds maximum allowed size (${MAX_FRONTMATTER_BYTES} characters).`];
  }
  const anchorAliasCount = (yamlString.match(/(?:^|[\s\[{,:])[&*][A-Za-z0-9_-]+/gm) ?? []).length;
  if (anchorAliasCount > MAX_YAML_ANCHORS_OR_ALIASES) {
    return ['YAML frontmatter contains too many anchors or aliases.'];
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(yamlString, { schema: yaml.JSON_SCHEMA });
  } catch {
    return ["Failed to parse YAML frontmatter. Check indentation and quote any values containing a colon (':')."];
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return ['YAML frontmatter must be a key-value mapping.'];
  }

  const frontmatter = parsed as Record<string, unknown>;

  // Portability check: only the 6 universal agentskills.io fields
  for (const key of Object.keys(frontmatter)) {
    if (!PORTABLE_FRONTMATTER_KEYS.has(key)) {
      errors.push(
        `Frontmatter field "${key}" is not one of the 6 portable Agent Skills fields (${Array.from(PORTABLE_FRONTMATTER_KEYS).join(', ')}). Remove it for cross-tool and Claude App ZIP compatibility.`
      );
    }
  }

  // Check name
  const name = frontmatter.name;
  if (typeof name !== 'string' || !name.trim()) {
    errors.push("Missing 'name' in frontmatter.");
  } else {
    if (name !== expectedName) {
      errors.push(`Frontmatter 'name' ("${name}") does not match skill name ("${expectedName}").`);
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      errors.push(`Frontmatter 'name' ("${name}") is not valid kebab-case.`);
    }
    if (name.length > 64) {
      errors.push(`Frontmatter 'name' must be 64 characters or fewer (currently ${name.length}).`);
    }
    if (BUILTIN_SKILL_COLLISIONS.has(name)) {
      errors.push(`Skill name "${name}" collides with a common built-in agent skill/command. Choose a more specific name.`);
    }
  }

  // Check description
  const description = frontmatter.description;
  if (typeof description !== 'string' || !description.trim()) {
    errors.push("Missing 'description' in frontmatter.");
  } else {
    const trimmedDesc = description.trim();
    if (description.length >= 1024) {
      errors.push("Frontmatter 'description' must be under 1024 characters.");
    }
    if (/<|>/.test(description)) {
      errors.push("Frontmatter 'description' must not contain XML tags (< or >).");
    }
    if (trimmedDesc.length < 30) {
      errors.push("Frontmatter 'description' is too short to trigger reliably. State what it does, when to use it, and casual phrases users type.");
    }
    if (/^(?:i\s+(?:am|can|will|help)|you\s+(?:can|will|should))\b/i.test(trimmedDesc)) {
      errors.push('Write frontmatter \'description\' in third person (e.g., "Reviews...", not "I can help...").');
    }
    if (
      trimmedDesc.length >= 30 &&
      !/\b(use\s+when|when\s+(?:the\s+user|asked|working|reviewing|creating|debugging|preparing|writing|editing)|trigger|before\s+(?:a\s+)?(?:commit|merge|release|deploy)|if\s+the\s+user)\b/i.test(
        trimmedDesc
      )
    ) {
      errors.push('Frontmatter \'description\' should explicitly state WHEN to trigger the skill (e.g., "Use when the user asks...").');
    }
  }

  // Security check on allowed-tools
  if ('allowed-tools' in frontmatter && hasUnscopedBash(frontmatter['allowed-tools'])) {
    errors.push(
      "Overly broad 'allowed-tools' grants unrestricted Bash execution without approval. Scope it narrowly (e.g., \"Bash(git diff *)\")."
    );
  }

  // Body checks (shared stats helper keeps UI budget and validator aligned)
  const body = content.slice(match[0].length);
  const stats = computeSkillStats(content);
  if (stats.bodyLines > 500) {
    errors.push(`SKILL.md body is ${stats.bodyLines} lines. Keep it under 500 lines and move deep details into references/.`);
  }

  if (stats.approxTokens > 5000) {
    errors.push(`SKILL.md is ~${stats.approxTokens} estimated tokens. Aim for under 5,000 tokens so it stays cheap and survives context compaction.`);
  }

  // Check for runtime-specific syntax outside fenced code blocks
  const nonCodeBody = stripFencedCodeBlocks(body);
  if (/!`[^`\n]+`/.test(nonCodeBody)) {
    errors.push(
      "SKILL.md contains inline '!' shell pre-commands, which are Claude-Code-specific and abort the skill if the command fails. Use portable step instructions or a script in scripts/ instead."
    );
  }
  if (/\$\{CLAUDE_SKILL_DIR\}/.test(nonCodeBody)) {
    errors.push(
      "SKILL.md references '${CLAUDE_SKILL_DIR}', which is Claude-Code-specific. Prefer portable relative paths (e.g., 'scripts/...') for cross-tool compatibility."
    );
  }

  // Secret scan across SKILL.md and optional artifacts
  const filesToScan: { label: string; text: string }[] = [
    { label: 'SKILL.md', text: content },
    ...optionalArtifacts.map((a) => ({ label: a.filePath, text: a.content })),
  ];
  for (const file of filesToScan) {
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.regex.test(file.text)) {
        errors.push(`Potential hardcoded secret (${pattern.label}) detected in "${file.label}". Never store credentials in a skill bundle.`);
      }
    }
  }

  // Progressive disclosure checks on optionalArtifacts
  for (const artifact of optionalArtifacts) {
    const relPath = normalizeRelativePath(artifact.filePath, expectedName);
    const basename = relPath.split('/').pop() || relPath;
    if (relPath && !body.includes(relPath) && !body.includes(basename)) {
      errors.push(
        `Artifact "${artifact.filePath}" is not linked from SKILL.md. Link every script, reference, and asset directly from SKILL.md so agents know when to use it.`
      );
    }

    if (relPath.startsWith('references/')) {
      const refLines = artifact.content.split(/\r?\n/);
      if (refLines.length > 100) {
        const headerPreview = refLines.slice(0, 35).join('\n');
        const hasToc =
          /\b(?:table of contents|contents)\b/i.test(headerPreview) ||
          (headerPreview.match(/\]\(#[^)]+\)/g)?.length ?? 0) >= 2;
        if (!hasToc) {
          errors.push(
            `Reference file "${artifact.filePath}" is ${refLines.length} lines without a Table of Contents at the top.`
          );
        }
      }
    }
  }

  return errors;
}
