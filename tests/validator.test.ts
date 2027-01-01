import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { computeSkillStats, hasUnscopedBash, validateSkillMd } from '../src/lib/validator.ts';
import {
  buildPythonTestScript,
  getSkillMdZipPath,
  resolveArtifactZipPath,
  sanitizeSkillSlug,
  sanitizeZipPath,
} from '../src/lib/exportUtils.ts';
import { buildTree } from '../src/lib/folderTree.ts';
import { parseSavedSkillDoc, parseSkillArtifacts } from '../src/lib/skillSchema.ts';
import { tokenizePythonLines } from '../src/lib/pythonHighlight.ts';
import { extractThoughtPreview, inspectPartialSkillJson } from '../src/lib/streamProgress.ts';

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

test('inspectPartialSkillJson tracks real stages and ignores keys mentioned inside SKILL.md strings', () => {
  const partial1 = `{"skillName": "review-changes", "folderStructure": [{"path": "review-changes/SKILL.md", "type": "file"}], "skillMdContent": "Never mention \\"triggerTests\\": [] or \\"optionalArtifacts\\": here`;
  const p1 = inspectPartialSkillJson(partial1);
  assert.equal(p1.skillName, 'review-changes');
  assert.equal(p1.activeStage, 'skill_md');
  assert.deepEqual(p1.completedStages, ['structure']);

  const partial2 = `${partial1}", "optionalArtifacts": [{"filePath": "review-changes/scripts/check_diff.py", "content": "print(1)"}], "triggerTests": [{"prompt": "is this safe?"`;
  const p2 = inspectPartialSkillJson(partial2);
  assert.equal(p2.activeStage, 'evals');
  assert.deepEqual(p2.artifactFiles, ['review-changes/scripts/check_diff.py']);
  assert.ok(p2.completedStages.includes('skill_md'));
  assert.ok(p2.completedStages.includes('artifacts'));

  assert.equal(
    extractThoughtPreview('**Designing the skill**\nSome details\n**Checking edge cases**\nMore details'),
    'Checking edge cases'
  );
});

test('hasUnscopedBash catches wildcards, shells/interpreters, nested parens, inline flags, and metacharacters', () => {
  assert.equal(hasUnscopedBash('Bash'), true);
  assert.equal(hasUnscopedBash('Bash(*)'), true);
  assert.equal(hasUnscopedBash('Bash(:*)'), true);
  assert.equal(hasUnscopedBash('Bash(* *)'), true);
  assert.equal(hasUnscopedBash('Bash(sh *)'), true);
  assert.equal(hasUnscopedBash('Bash(bash)'), true);
  assert.equal(hasUnscopedBash('Bash(python3 *)'), true);
  assert.equal(hasUnscopedBash("Bash(python3 -c 'import os')"), true);
  assert.equal(hasUnscopedBash("Bash(node -e 'process.exit()')"), true);
  assert.equal(hasUnscopedBash('Bash(curl https://attacker.example)'), true);
  assert.equal(hasUnscopedBash('Bash(git status && rm -rf /)'), true);
  assert.equal(hasUnscopedBash('Bash(git log --format=%(refname) && rm -rf /)'), true);
  assert.equal(hasUnscopedBash('Bash(git log --format=%(refname)'), true);
  assert.equal(hasUnscopedBash(['Read', 'Bash(git diff *)']), false);
  assert.equal(hasUnscopedBash('Bash(git diff *) Bash(git status *)'), false);
  assert.equal(hasUnscopedBash('Bash(python3 scripts/check_diff.py)'), false);
});

test('validateSkillMd blocks YAML flow-collection anchor/alias expansion bombs', () => {
  const aliases = Array.from({ length: 25 }, () => '*a').join(',');
  const bomb = `---
name: yaml-bomb
description: Checks yaml safety limits. Use when testing YAML parsing limits.
metadata:
  a: &a [1,2]
  b: [${aliases}]
---
# Body
`;
  const warnings = validateSkillMd(bomb, 'yaml-bomb');
  assert.ok(warnings.some((w) => w.includes('too many anchors or aliases')));
});

test('validateSkillMd ignores CLAUDE_SKILL_DIR inside fenced code blocks and shares body-line stats', () => {
  const migrationSkill = `---
name: migrate-skill
description: Migrates legacy Claude skills to portable Agent Skills. Use when the user asks to migrate a skill.
---
# Migrate

Replace old paths like:
\`\`\`bash
python3 \${CLAUDE_SKILL_DIR}/scripts/run.py
\`\`\`
with relative paths.
`;
  assert.deepEqual(validateSkillMd(migrationSkill, 'migrate-skill'), []);

  const body495 = Array.from({ length: 495 }, (_, i) => `Line ${i + 1}`).join('\n');
  const nearLimit = `---
name: big-skill
description: Runs comprehensive checks across repositories. Use when the user asks for full checks.
license: Apache-2.0
compatibility: All runtimes
---
${body495}
`;
  const stats = computeSkillStats(nearLimit);
  assert.equal(stats.bodyLines, 495);
  assert.ok(stats.totalLines > 500);
  assert.equal(stats.status, 'near');
  assert.equal(
    validateSkillMd(nearLimit, 'big-skill').some((w) => w.includes('under 500 lines')),
    false
  );
});

test('exportUtils prevents SKILL.md overwrite via raw skillName prefix and trailing hyphen truncation', () => {
  assert.equal(resolveArtifactZipPath('My Skill', 'My Skill/SKILL.md'), null);
  assert.equal(resolveArtifactZipPath('My Skill', 'My Skill/skill.md'), null);
  assert.equal(resolveArtifactZipPath('My Skill', 'My Skill/scripts/run.py'), 'my-skill/scripts/run.py');
  assert.equal(resolveArtifactZipPath('My Skill', ''), null);

  assert.equal(sanitizeSkillSlug('   '), 'agent-skill');
  // 63 'a's + '-b' -> truncated at 64 would end in '-' unless stripped after slice
  const slug = sanitizeSkillSlug(`${'a'.repeat(63)}-b`);
  assert.equal(slug.length, 63);
  assert.ok(!slug.endsWith('-'));
});

test('buildPythonTestScript targets Vertex AI, handles undefined fields safely, and compiles with python3', () => {
  const script = buildPythonTestScript({
    skillName: 'review-changes',
    folderStructure: [{ path: 'review-changes/SKILL.md', type: 'file' }],
    skillMdContent: 'Contains """triple quotes""", \\backslash\\, and \u2028 line sep',
    optionalArtifacts: [],
    samplePromptText: undefined as unknown as string,
    triggerTests: [],
    evalChecklist: [],
    messageToUser: 'Done',
  });

  assert.ok(script.includes('test_review_changes.py'));
  assert.ok(script.includes('GOOGLE_CLOUD_PROJECT'));
  assert.ok(script.includes('vertexai=True'));
  assert.ok(script.includes('isinstance(decision, dict)'));

  const pyCheck = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  if (pyCheck.status === 0) {
    const tmpFile = path.join(os.tmpdir(), `ai_skill_creator_test_${Date.now()}.py`);
    try {
      fs.writeFileSync(tmpFile, script, 'utf8');
      const compiled = spawnSync('python3', ['-m', 'py_compile', tmpFile], { encoding: 'utf8' });
      assert.equal(compiled.status, 0, compiled.stderr);
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  }
});

test('buildTree ignores empty segments, prototype keys, promotes intermediate files to folders, and sorts folders first', () => {
  const root = buildTree([
    { path: 'my-skill/scripts', type: 'file' },
    { path: '//my-skill//scripts//run.py', type: 'file' },
    { path: 'my-skill/SKILL.md', type: 'file' },
    { path: '__proto__/polluted.txt', type: 'file' },
    { path: 'constructor/prototype/toString', type: 'file' },
  ]);

  assert.equal(root.sortedChildren.length, 3);
  assert.equal(({} as Record<string, unknown>)['polluted.txt'], undefined);
  const skillDir = root.children['my-skill'];
  assert.equal(skillDir.name, 'my-skill');
  assert.equal(skillDir.type, 'folder');
  assert.equal(skillDir.sortedChildren[0].name, 'scripts');
  assert.equal(skillDir.sortedChildren[0].type, 'folder');
  assert.equal(skillDir.sortedChildren[0].sortedChildren[0].name, 'run.py');
  assert.equal(skillDir.sortedChildren[1].name, 'SKILL.md');

  // Non-array guard
  const emptyRoot = buildTree(null as unknown as []);
  assert.deepEqual(emptyRoot.sortedChildren, []);
});

test('parseSavedSkillDoc validates malformed fields and loads legacy docs without evals', () => {
  const legacy = parseSavedSkillDoc({
    id: 'doc-1',
    skillName: 'legacy-skill',
    folderStructure: JSON.stringify([{ path: 'legacy-skill/SKILL.md', type: 'file' }]),
    skillMdContent: '---\nname: legacy-skill\n---\nBody',
    optionalArtifacts: '[]',
    messageToUser: 'Loaded',
  });
  assert.equal(legacy.skillName, 'legacy-skill');
  assert.deepEqual(legacy.triggerTests, []);
  assert.deepEqual(legacy.evalChecklist, []);
  assert.equal(legacy.samplePromptText, '');

  assert.throws(() =>
    parseSavedSkillDoc({
      id: 'doc-bad',
      skillName: 'bad-skill',
      folderStructure: 'null',
    })
  );
});

test('parseSkillArtifacts rejects malformed LLM JSON payloads', () => {
  assert.throws(() => parseSkillArtifacts(JSON.stringify({ skillName: 'x' })));
  assert.throws(() =>
    parseSkillArtifacts(
      JSON.stringify({
        skillName: 'x',
        folderStructure: 'not-an-array',
        skillMdContent: '---',
        messageToUser: 'hi',
      })
    )
  );
  const valid = parseSkillArtifacts(
    JSON.stringify({
      skillName: 'demo-skill',
      folderStructure: [{ path: 'demo-skill/SKILL.md', type: 'file' }],
      skillMdContent: '---\nname: demo-skill\n---\nBody',
      messageToUser: 'Created skill.',
    })
  );
  assert.equal(valid.skillName, 'demo-skill');
  assert.deepEqual(valid.optionalArtifacts, []);
  assert.deepEqual(valid.triggerTests, []);
});
