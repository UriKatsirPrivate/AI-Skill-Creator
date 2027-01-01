# AI Skill Creator

AI Skill Creator helps developers and domain experts turn natural-language use cases into complete, portable **Agent Skills** following the open [agentskills.io](https://agentskills.io) specification — compatible with Gemini CLI, Claude Code, Claude App, Cursor, Codex, and GitHub Copilot.

## Features

- **Portable Skill Generation**: Uses Gemini Helium (`gemini-helium`) via Vertex AI to generate `<skillName>/SKILL.md` plus supporting `scripts/`, `references/`, and `assets/` using only the 6 universal `agentskills.io` frontmatter fields (`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`).
- **Built-in Spec & Security Validator**: Automatically checks frontmatter syntax, 64-char kebab-case naming, built-in name collisions, third-person triggerable descriptions, 500-line / 5,000-token budgets, direct links to optional artifacts, reference TOCs, unscoped `Bash` in `allowed-tools`, and hardcoded secret patterns.
- **Evals ("Did it open? Did it obey?")**: Generates positive and near-miss negative trigger prompts plus a behavioral compliance checklist, viewable in the **Evals** tab and runnable via the standalone Python eval harness (`test_<skill>.py`, including with-vs-without comparison and `--judge` grading).
- **Clean ZIP Export & Install Guide**: Downloads a clean `<skillName>.zip` containing only `<skillName>/SKILL.md` and its supporting folders (ready for direct Claude App upload or unzipping into `.claude/skills/`, `~/.claude/skills/`, or `.gemini/skills/`), with `test_<skill>.py` downloadable separately.
- **Firebase Integration**: Google Sign-in via Firebase Auth and per-user persistence in Cloud Firestore.

## Getting Started

### Prerequisites

- A Google Cloud Project with the Vertex AI API enabled.
- A Firebase Project for authentication and database features.

### Setup

1. **Google Cloud Authentication**: The server calls Gemini via Vertex AI using Application Default Credentials — no API key required. Locally, run `gcloud auth application-default login`; in Cloud Run, grant the service's runtime service account the `roles/aiplatform.user` role. Set `GOOGLE_CLOUD_PROJECT` and `GOOGLE_CLOUD_LOCATION` (see `.env.example`).
2. **Firebase Configuration**:
   - The app expects a `firebase-applet-config.json` file in the root directory.
   - Ensure your domain (e.g., `skill.genaitools.cloud`) is added to the **Authorized Domains** list in the Firebase Console.
   - Deploy `firestore.rules` so the optional `triggerTests` and `evalChecklist` fields are accepted on writes.

### Development

```bash
# Install dependencies
npm install

# Start the development server (Express + Vite)
npm run dev

# Type-check and run validator/export unit tests
npm run lint && npm test
```

## Project Structure

- `src/components/`: React components for the Chat and Artifacts panels (including the Evals tab and install guide).
- `src/lib/validator.ts`: Portable `agentskills.io` spec, progressive-disclosure, and security validator.
- `src/lib/exportUtils.ts`: Zip-slip-safe path normalization and Python evaluation harness generator.
- `src/services/geminiService.ts`: Thin client that calls the server's `/api/generate` endpoint — no Gemini SDK or credentials on the client.
- `src/firebase.ts`: Firebase initialization and configuration.
- `server.ts`: Express server exposing `/api/generate` and serving the built app.
- `server/gemini.ts`: Server-side Gemini integration — calls Vertex AI via Application Default Credentials.
- `tests/validator.test.ts`: Unit tests for skill validation, ZIP path sanitization, and Python harness generation.
- `firestore.rules`: Security rules for protecting user data in Firestore.

## Deployment

The app deploys to Cloud Run via Cloud Build:

```bash
deploy/deploy.sh
```

This builds the `Dockerfile`, pushes the image to Artifact Registry, and deploys to the `ai-skill-creator` Cloud Run service (see `deploy/cloudbuild.yaml`). The runtime service account only needs `roles/aiplatform.user` — no secrets are configured.

## Security

- **Least Privilege**: Firestore rules ensure users can only access their own data; the Cloud Run runtime service account only holds `roles/aiplatform.user`.
- **No API Keys**: Gemini is called server-side via Vertex AI using Application Default Credentials, so there is no API key to leak, store, or rotate.
- **Sanitized Exports & Safe Skill Linting**: Downloaded ZIPs sanitize file paths against traversal, Python eval scripts embed payloads via JSON encoding to prevent string breakout, and the validator flags unscoped `Bash` permissions and accidental hardcoded secrets.

## License

Apache-2.0
