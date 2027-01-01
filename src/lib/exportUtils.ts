import { SkillArtifacts } from '../types';

export function sanitizeSkillSlug(skillName: string): string {
  const cleaned = skillName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'agent-skill';
}

export function sanitizeZipPath(rawPath: string): string {
  return rawPath
    .replace(/^[a-zA-Z]:/, '')
    .split(/[/\\]/)
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/');
}

export function getSkillMdZipPath(skillName: string): string {
  return `${sanitizeSkillSlug(skillName)}/SKILL.md`;
}

export function resolveArtifactZipPath(skillName: string, filePath: string): string | null {
  const slug = sanitizeSkillSlug(skillName);
  const sanitized = sanitizeZipPath(filePath);
  if (!sanitized) return null;

  // Avoid overwriting SKILL.md if the model also listed it in optionalArtifacts
  if (sanitized.toLowerCase() === 'skill.md' || sanitized.toLowerCase() === `${slug}/skill.md`) {
    return null;
  }

  if (sanitized.startsWith(`${slug}/`)) {
    return sanitized;
  }

  // If the model prefixed with a different root matching the raw skillName, strip it
  const rawRoot = sanitizeZipPath(skillName);
  if (rawRoot && sanitized.startsWith(`${rawRoot}/`)) {
    return `${slug}/${sanitized.slice(rawRoot.length + 1)}`;
  }

  return `${slug}/${sanitized}`;
}

function toPythonJsonLiteral(value: unknown): string {
  // Single-line JSON escaped for embedding inside a Python double-quoted string literal
  const jsonText = JSON.stringify(value);
  const pyEscaped = jsonText
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `json.loads("${pyEscaped}")`;
}

export function buildPythonTestScript(artifacts: SkillArtifacts, model = 'gemini-helium'): string {
  const slug = sanitizeSkillSlug(artifacts.skillName);
  const safeTitle = artifacts.skillName.replace(/[\r\n]+/g, ' ');
  const triggerTests = Array.isArray(artifacts.triggerTests) ? artifacts.triggerTests : [];
  const evalChecklist = Array.isArray(artifacts.evalChecklist) ? artifacts.evalChecklist : [];

  return `# Evaluation harness for Agent Skill: ${safeTitle}
# Tests both questions: (1) Did it open? (trigger accuracy) and (2) Did it obey? (with vs. without skill)
# Install SDK: pip install google-genai
# Run:         export GEMINI_API_KEY="your-key" && python3 test_skill.py
# Optional:    python3 test_skill.py --judge   (also grades responses against the eval checklist)

import argparse
import json
import pathlib
import re
import sys
from google import genai
from google.genai import types

MODEL = ${toPythonJsonLiteral(model)}
SKILL_NAME = ${toPythonJsonLiteral(slug)}
EMBEDDED_SKILL_MD = ${toPythonJsonLiteral(artifacts.skillMdContent)}
SAMPLE_PROMPT = ${toPythonJsonLiteral(artifacts.samplePromptText)}
TRIGGER_TESTS = ${toPythonJsonLiteral(triggerTests)}
EVAL_CHECKLIST = ${toPythonJsonLiteral(evalChecklist)}


def load_skill_md() -> str:
    """Load SKILL.md from <skill-name>/SKILL.md or ./SKILL.md, falling back to embedded content."""
    for candidate in (pathlib.Path(SKILL_NAME) / "SKILL.md", pathlib.Path("SKILL.md")):
        if candidate.is_file():
            return candidate.read_text(encoding="utf-8")
    return EMBEDDED_SKILL_MD


def extract_frontmatter_summary(skill_md: str) -> str:
    """Extract only YAML frontmatter (Layer 1: name + description) for trigger testing."""
    match = re.match(r"^---\\r?\\n([\\s\\S]*?)\\r?\\n---", skill_md)
    return match.group(1).strip() if match else f"name: {SKILL_NAME}"


def run_trigger_tests(client: genai.Client, frontmatter: str) -> None:
    if not TRIGGER_TESTS:
        print("No trigger tests defined.\\n")
        return

    print("=== 1. DID IT OPEN? (Trigger accuracy using name + description only) ===")
    passed = 0
    for idx, case in enumerate(TRIGGER_TESTS, start=1):
        prompt = case["prompt"]
        expected = bool(case["shouldTrigger"])
        router_prompt = (
            "You are an agent skill router. Given ONLY the skill metadata below, "
            "decide whether this skill should be opened for the user's request.\\n"
            "Reply with valid JSON: {\\"trigger\\": true|false, \\"reason\\": \\"short explanation\\"}\\n\\n"
            f"Skill metadata:\\n{frontmatter}\\n\\n"
            f"User request:\\n{prompt}"
        )
        res = client.models.generate_content(
            model=MODEL,
            contents=router_prompt,
            config=types.GenerateContentConfig(
                temperature=0.0,
                response_mime_type="application/json",
            ),
        )
        try:
            decision = json.loads(res.text or "{}")
            actual = bool(decision.get("trigger"))
            reason = decision.get("reason", "")
        except json.JSONDecodeError:
            actual = False
            reason = f"Unparseable response: {res.text}"

        ok = actual == expected
        passed += int(ok)
        status = "PASS" if ok else "FAIL"
        print(f"  [{status}] #{idx}: {prompt!r}")
        print(f"         expected={expected} actual={actual} — {reason}")

    print(f"Trigger score: {passed}/{len(TRIGGER_TESTS)}\\n")


def run_compliance_comparison(client: genai.Client, skill_md: str, auto_judge: bool) -> None:
    print("=== 2. DID IT OBEY? (Baseline WITHOUT skill vs. WITH skill) ===")
    print(f"Sample prompt:\\n{SAMPLE_PROMPT}\\n")

    baseline = client.models.generate_content(
        model=MODEL,
        contents=SAMPLE_PROMPT,
        config=types.GenerateContentConfig(temperature=0.2),
    ).text or ""

    with_skill = client.models.generate_content(
        model=MODEL,
        contents=SAMPLE_PROMPT,
        config=types.GenerateContentConfig(
            system_instruction=skill_md,
            temperature=0.2,
        ),
    ).text or ""

    print("--- WITHOUT SKILL (Baseline) ---")
    print(baseline)
    print("\\n--- WITH SKILL ---")
    print(with_skill)

    if EVAL_CHECKLIST:
        print("\\n--- COMPLIANCE CHECKLIST ---")
        for item in EVAL_CHECKLIST:
            print(f"  [ ] {item}")

        if auto_judge:
            print("\\n--- AUTOMATED CHECKLIST GRADING ---")
            judge_prompt = (
                "Grade both responses against every checklist item. "
                "Return JSON: {\\"items\\": [{\\"criterion\\": str, \\"without_skill\\": bool, \\"with_skill\\": bool, \\"note\\": str}]}\\n\\n"
                f"Checklist:\\n{json.dumps(EVAL_CHECKLIST, indent=2)}\\n\\n"
                f"WITHOUT SKILL:\\n{baseline}\\n\\n"
                f"WITH SKILL:\\n{with_skill}"
            )
            verdict = client.models.generate_content(
                model=MODEL,
                contents=judge_prompt,
                config=types.GenerateContentConfig(
                    temperature=0.0,
                    response_mime_type="application/json",
                ),
            ).text or "{}"
            print(verdict)


def main() -> int:
    parser = argparse.ArgumentParser(description=f"Evaluate the {SKILL_NAME} Agent Skill.")
    parser.add_argument("--judge", action="store_true", help="Auto-grade with/without responses against the checklist.")
    args = parser.parse_args()

    client = genai.Client()
    skill_md = load_skill_md()
    frontmatter = extract_frontmatter_summary(skill_md)

    run_trigger_tests(client, frontmatter)
    run_compliance_comparison(client, skill_md, auto_judge=args.judge)
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;
}
