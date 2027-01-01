import yaml from 'js-yaml';

export interface OptionalArtifactLike {
  filePath: string;
  content: string;
}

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

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, '');
}

function hasUnscopedBash(allowedTools: unknown): boolean {
  const entries: string[] = [];
  if (typeof allowedTools === 'string') {
    // Split on commas or whitespace outside parentheses
    const matches = allowedTools.match(/[A-Za-z0-9_-]+(?:\([^)]*\))?/g);
    if (matches) entries.push(...matches);
  } else if (Array.isArray(allowedTools)) {
    for (const item of allowedTools) {
      if (typeof item === 'string') entries.push(item.trim());
    }
  }

  return entries.some((entry) => {
    const trimmed = entry.trim();
    return /^Bash$/i.test(trimmed) || /^Bash\(\s*\*?\s*\)$/i.test(trimmed);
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
  optionalArtifacts: OptionalArtifactLike[] = []
): string[] {
  const errors: string[] = [];

  // Check for frontmatter block (supports LF and CRLF)
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return ["Missing or malformed YAML frontmatter. It must start on line 1 and be bounded by '---'."];
  }

  const yamlString = match[1];
  let parsed: unknown;
  try {
    parsed = yaml.load(yamlString);
  } catch {
    return ["Failed to parse YAML frontmatter. Check indentation and quote any values containing a colon (':')."];
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return ["YAML frontmatter must be a key-value mapping."];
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
      errors.push("Write frontmatter 'description' in third person (e.g., \"Reviews...\", not \"I can help...\").");
    }
    if (
      trimmedDesc.length >= 30 &&
      !/\b(use\s+when|when\s+(?:the\s+user|asked|working|reviewing|creating|debugging|preparing|writing|editing)|trigger|before\s+(?:a\s+)?(?:commit|merge|release|deploy)|if\s+the\s+user)\b/i.test(
        trimmedDesc
      )
    ) {
      errors.push("Frontmatter 'description' should explicitly state WHEN to trigger the skill (e.g., \"Use when the user asks...\").");
    }
  }

  // Security check on allowed-tools
  if ('allowed-tools' in frontmatter && hasUnscopedBash(frontmatter['allowed-tools'])) {
    errors.push(
      "Overly broad 'allowed-tools' grants unrestricted Bash execution without approval. Scope it narrowly (e.g., \"Bash(git diff *)\")."
    );
  }

  // Body checks
  const body = content.slice(match[0].length);
  const bodyLines = body.trim() ? body.trim().split(/\r?\n/).length : 0;
  if (bodyLines > 500) {
    errors.push(`SKILL.md body is ${bodyLines} lines. Keep it under 500 lines and move deep details into references/.`);
  }

  const approxTokens = Math.ceil(content.length / 4);
  if (approxTokens > 5000) {
    errors.push(`SKILL.md is ~${approxTokens} estimated tokens. Aim for under 5,000 tokens so it stays cheap and survives context compaction.`);
  }

  // Check for runtime-specific syntax outside fenced code blocks
  const nonCodeBody = stripFencedCodeBlocks(body);
  if (/!`[^`\n]+`/.test(nonCodeBody)) {
    errors.push(
      "SKILL.md contains inline '!' shell pre-commands, which are Claude-Code-specific and abort the skill if the command fails. Use portable step instructions or a script in scripts/ instead."
    );
  }
  if (/\$\{CLAUDE_SKILL_DIR\}/.test(body)) {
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
