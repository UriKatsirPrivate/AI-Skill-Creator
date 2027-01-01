import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSkillMd } from '../src/lib/validator.ts';
import {
  buildPythonTestScript,
  getSkillMdZipPath,
  resolveArtifactZipPath,
  sanitizeZipPath,
} from '../src/lib/exportUtils.ts';
import { tokenizePythonLines } from '../src/lib/pythonHighlight.ts';

const VALID_SKILL = `---
name: review-changes
description: "Reviews uncommitted code changes for bugs, security holes, and missing tests. Use when the user asks for a review, asks \\"is this safe to merge?\\", or is about to commit. Not for code style formatting."
allowed-tools: Bash(git diff *) Bash(git status *)
---
# Review changes

1. Run \`scripts/check_diff.py\` to list changed functions.
2. Read \`references/checklist.md\` for security edge cases.
3. Report at most 5 findings, worst first.

Nothing serious? Say "Safe to commit".
`;

test('validateSkillMd passes a clean portable skill with linked artifacts', () => {
  const warnings = validateSkillMd(VALID_SKILL, 'review-changes', [
    { filePath: 'review-changes/scripts/check_diff.py', content: 'print("ok")' },
    { filePath: 'review-changes/references/checklist.md', content: '# Checklist\n- Item 1\n' },
  ]);
  assert.deepEqual(warnings, []);
});

test('validateSkillMd enforces 64-char max name length and flags built-in collisions', () => {
  const longName = 'a'.repeat(65);
  const longSkill = `---
name: ${longName}
description: Reviews pull requests for regressions. Use when the user asks for a PR review.
---
# Body
`;
  const longWarnings = validateSkillMd(longSkill, longName);
  assert.ok(longWarnings.some((w) => w.includes('64 characters')));

  const builtinSkill = `---
name: code-review
description: Reviews pull requests for regressions. Use when the user asks for a PR review.
---
# Body
`;
  const builtinWarnings = validateSkillMd(builtinSkill, 'code-review');
  assert.ok(builtinWarnings.some((w) => w.includes('collides with a common built-in')));
});

test('validateSkillMd flags non-portable frontmatter fields and Claude-only syntax', () => {
  const skill = `---
name: write-pr
description: Writes a pull request description from commits. Use when the user asks to write a PR.
disable-model-invocation: true
context: fork
---
Commits: !\`git log --oneline main..HEAD\`
Run python3 \${CLAUDE_SKILL_DIR}/scripts/gen.py
`;
  const warnings = validateSkillMd(skill, 'write-pr');
  assert.ok(warnings.some((w) => w.includes('disable-model-invocation')));
  assert.ok(warnings.some((w) => w.includes('context')));
  assert.ok(warnings.some((w) => w.includes("inline '!'")));
  assert.ok(warnings.some((w) => w.includes('CLAUDE_SKILL_DIR')));
});

test('validateSkillMd flags weak, first-person, and trigger-less descriptions', () => {
  const skill = `---
name: my-helper
description: I can help you with Python refactoring and debugging.
---
# Body
`;
  const warnings = validateSkillMd(skill, 'my-helper');
  assert.ok(warnings.some((w) => w.includes('third person')));
  assert.ok(warnings.some((w) => w.includes('WHEN to trigger')));
});

test('validateSkillMd flags unscoped Bash, secrets, body > 500 lines, and unlinked/long references', () => {
  const longBody = Array.from({ length: 505 }, (_, i) => `Step ${i + 1}`).join('\n');
  const skill = `---
name: deploy-app
description: Deploys services safely to staging. Use when the user asks to deploy to staging.
allowed-tools: Bash
---
${longBody}
`;
  const longRef = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}`).join('\n');
  const warnings = validateSkillMd(skill, 'deploy-app', [
    { filePath: 'deploy-app/scripts/orphan.py', content: 'API_KEY = "AIzaSyDummyKeyValue12345678901234567890"' },
    { filePath: 'deploy-app/references/deep.md', content: longRef },
  ]);

  assert.ok(warnings.some((w) => w.includes('unrestricted Bash')));
  assert.ok(warnings.some((w) => w.includes('under 500 lines')));
  assert.ok(warnings.some((w) => w.includes('Potential hardcoded secret')));
  assert.ok(warnings.some((w) => w.includes('orphan.py') && w.includes('not linked')));
  assert.ok(warnings.some((w) => w.includes('deep.md') && w.includes('Table of Contents')));
});

test('validateSkillMd supports CRLF line endings and reports colon-quoting hint on broken YAML', () => {
  const crlfSkill = VALID_SKILL.replace(/\n/g, '\r\n');
  const okWarnings = validateSkillMd(crlfSkill, 'review-changes');
  assert.deepEqual(okWarnings, []);

  const brokenYaml = `---
name: bad-yaml
description: Reviews code: bugs first
---
# Body
`;
  const errWarnings = validateSkillMd(brokenYaml, 'bad-yaml');
  assert.ok(errWarnings.some((w) => w.includes("colon (':')")));
});

test('exportUtils enforces uppercase <skillName>/SKILL.md and prevents zip-slip traversal', () => {
  assert.equal(getSkillMdZipPath('review-changes'), 'review-changes/SKILL.md');
  assert.equal(sanitizeZipPath('C:\\..\\..\\etc/passwd'), 'etc/passwd');
  assert.equal(
    resolveArtifactZipPath('review-changes', 'scripts/untested.py'),
    'review-changes/scripts/untested.py'
  );
  assert.equal(
    resolveArtifactZipPath('review-changes', 'review-changes/scripts/untested.py'),
    'review-changes/scripts/untested.py'
  );
  assert.equal(
    resolveArtifactZipPath('review-changes', '../../SKILL.md'),
    null
  );
});

test('buildPythonTestScript safely embeds triple quotes and generates eval harness', () => {
  const script = buildPythonTestScript({
    skillName: 'review-changes',
    folderStructure: [{ path: 'review-changes/SKILL.md', type: 'file' }],
    skillMdContent: 'Contains """triple quotes""" and \\backslash\\',
    optionalArtifacts: [],
    samplePromptText: 'Check """this""" diff',
    triggerTests: [
      { prompt: 'is this safe to merge?', shouldTrigger: true, reason: 'Direct commit safety check' },
      { prompt: 'explain this function', shouldTrigger: false, reason: 'Near-miss explanation request' },
    ],
    evalChecklist: ['Reports at most 5 findings', 'Does not edit files'],
    messageToUser: 'Done',
  });

  assert.ok(script.includes('SKILL.md'));
  assert.ok(script.includes('run_trigger_tests'));
  assert.ok(script.includes('run_compliance_comparison'));
  assert.ok(!script.includes('"""Contains'));
});

test('tokenizePythonLines preserves exact source text and highlights key constructs', () => {
  const sample = `# Comment line\n@decorator\ndef run(x: int = 42) -> str:\n    """Multi-line\n    docstring"""\n    return f"val={x}"\n`;
  const lines = tokenizePythonLines(sample);
  const reconstructed = lines.map((line) => line.map((t) => t.value).join('')).join('\n');
  assert.equal(reconstructed, sample);
  assert.equal(lines[0][0].type, 'comment');
  assert.equal(lines[1][0].type, 'decorator');
  assert.ok(lines[2].some((t) => t.type === 'keyword' && t.value === 'def'));
  assert.ok(lines[2].some((t) => t.type === 'function' && t.value === 'run'));
  assert.ok(lines[2].some((t) => t.type === 'number' && t.value === '42'));
  assert.ok(lines[3].some((t) => t.type === 'string'));
  assert.ok(lines[4].some((t) => t.type === 'string'));
});
