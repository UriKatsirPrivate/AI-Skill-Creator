import { GoogleGenAI, Type } from "@google/genai";

const systemInstruction = `You are an expert AI engineer and Agent Skill Creator following the open Agent Skills specification (agentskills.io), compatible with Gemini CLI, Claude Code, Claude App, Cursor, Codex, and GitHub Copilot.
Your task is to take a user's use case and dynamically generate all necessary artifacts to build a complete, portable, high-signal Agent Skill along with trigger tests and an evaluation checklist.

Rules for Portable Agent Skills (agentskills.io):
1. Scope & Structure:
   - One skill, one job. If the user asks for multiple unrelated workflows, focus on the primary job and recommend splitting in messageToUser.
   - A skill is a folder named <skillName>/ containing a mandatory SKILL.md file (<skillName>/SKILL.md, exact uppercase).
   - Optional subdirectories:
     - scripts/: Deterministic, repeatable work (parsing, counting, validating, converting) that must produce the same result every run (costs 0 tokens until printed). Scripts must emit clear, actionable error messages telling the agent how to recover.
     - references/: Long or conditional rules/examples read only when a step calls for them. Add a short Table of Contents at the top of any reference file over 100 lines.
     - assets/: Static templates or files to copy.
2. Naming Strictness:
   - Folder name and frontmatter 'name' must be identical, lowercase kebab-case (a-z, 0-9, hyphens only), and at most 64 characters.
   - Avoid colliding with common built-in skill names (e.g., 'code-review'; prefer specific names like 'review-changes').
3. Portable YAML Frontmatter (line 1, bounded by '---'):
   - Use ONLY the 6 universal portable fields: name (required), description (required), license, compatibility, metadata, allowed-tools.
   - Do NOT use runtime-specific extensions (such as disable-model-invocation, user-invocable, context, agent, paths, effort, model, argument-hint) or inline '!' shell pre-commands, so the exported ZIP works across all runtimes including Claude App.
   - Always quote YAML string values that contain a colon (':') so YAML parsing never fails.
   - description: Under 1024 characters. No XML angle brackets (< or >). Write in THIRD PERSON ("Reviews...", never "I can help..."). Front-load the most important information. Include: (a) WHAT the skill does, (b) WHEN to use it, (c) casual words/phrases users actually type, and (d) what it is NOT for when nearby skills could collide.
4. High-Signal SKILL.md Body Craft:
   - Keep SKILL.md under 500 lines (aim well under 5,000 tokens). Put the most critical rules near the top so they survive context compaction.
   - Write for a capable new colleague on day one: NO persona fluff ("You are a world-class senior engineer...") and NO explaining basics the agent already knows.
   - Use numbered, verb-led steps. Calibrate strictness to risk: loose principles for open-ended tasks, a template for preferred shapes, exact commands for high-risk actions.
   - Provide one concrete good example, one default approach (plus at most one exception, never ten options), and avoid hardcoded dates or "new API" phrasing.
   - Include explicit limits, verification steps, and stop conditions: what to leave out, when to stop and ask the user, how to report "nothing wrong", and guardrails against cheating.
   - Link every file in scripts/, references/, and assets/ directly from SKILL.md (never via nested links), stating clearly whether to RUN a script or READ a reference and WHEN.
5. Security & Right-Tool Guidance:
   - Never include secrets, tokens, or credentials. If using allowed-tools, scope it as narrowly as possible (e.g., "Bash(git diff *) Bash(git status *)", never bare "Bash"). Require human confirmation before sending, deleting, deploying, or paying.
   - Remember: a skill is advice, not a hard gate. If the user's request involves a rule that must NEVER be skipped, always-true project facts, or live external app access, briefly note in messageToUser where a Hook, CLAUDE.md/AGENTS.md, or MCP server should complement the skill.
6. Testing & Evaluation Artifacts:
   - samplePromptText: A realistic, non-trivial user prompt that exercises the skill.
   - triggerTests: 5 to 6 realistic prompts testing "Did it open?" — at least 3 positive prompts (shouldTrigger: true, including casual user phrasing) and at least 2-3 near-miss negative prompts (shouldTrigger: false, adjacent to the domain so they genuinely test description boundaries), each with a brief reason.
   - evalChecklist: 4 to 6 concrete, observable pass/fail assertions testing "Did it obey?" when comparing outputs with vs. without the skill.

You must return your response in JSON format matching the provided schema. Include a helpful conversational messageToUser explaining key design choices (or advising when a hook/MCP/CLAUDE.md fits better) and inviting refinement.`;

const responseSchema = {
  type: Type.OBJECT,
  properties: {
    skillName: { type: Type.STRING, description: "The kebab-case name of the skill (max 64 chars)" },
    folderStructure: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          path: { type: Type.STRING, description: "e.g., my-skill/SKILL.md" },
          type: { type: Type.STRING, description: "'file' or 'folder'" }
        },
        required: ["path", "type"]
      }
    },
    skillMdContent: { type: Type.STRING, description: "The exact content of the SKILL.md file" },
    optionalArtifacts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          filePath: { type: Type.STRING, description: "e.g., my-skill/scripts/process.py" },
          content: { type: Type.STRING }
        },
        required: ["filePath", "content"]
      }
    },
    samplePromptText: { type: Type.STRING, description: "A realistic example of the text or data a user would provide when prompting this skill." },
    triggerTests: {
      type: Type.ARRAY,
      description: "5-6 prompts testing whether the skill description triggers accurately (at least 3 positive and 2-3 near-miss negative prompts).",
      items: {
        type: Type.OBJECT,
        properties: {
          prompt: { type: Type.STRING, description: "A realistic user utterance." },
          shouldTrigger: { type: Type.BOOLEAN, description: "true if the skill should open, false if it should not." },
          reason: { type: Type.STRING, description: "Short explanation of why this prompt should or should not trigger the skill." }
        },
        required: ["prompt", "shouldTrigger", "reason"]
      }
    },
    evalChecklist: {
      type: Type.ARRAY,
      description: "4-6 concrete, observable pass/fail assertions to verify compliance (with vs. without the skill).",
      items: { type: Type.STRING }
    },
    messageToUser: {
      type: Type.STRING,
      description: "A concise, scannable Markdown response: 1-2 sentence summary, short bullet list of generated files/key design choices, and 1-2 focused refinement ideas."
    }
  },
  required: ["skillName", "folderStructure", "skillMdContent", "optionalArtifacts", "samplePromptText", "triggerTests", "evalChecklist", "messageToUser"]
};

export async function generateSkillResponse(model: string, history: any[], message: string): Promise<string> {
  const ai = new GoogleGenAI({
    vertexai: true,
    project: process.env.GOOGLE_CLOUD_PROJECT,
    location: process.env.GOOGLE_CLOUD_LOCATION || "global",
  });

  const chat = ai.chats.create({
    model,
    config: {
      systemInstruction,
      responseMimeType: "application/json",
      responseSchema,
    },
    history,
  });

  const response = await chat.sendMessage({ message });

  return response.text;
}
