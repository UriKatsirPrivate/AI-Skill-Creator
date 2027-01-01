import express, { type Express, type NextFunction, type Request, type Response } from "express";
import path from "path";
import { fileURLToPath } from "url";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { z } from "zod";
import {
  ALLOWED_MODELS,
  type AllowedModel,
  type ApiErrorCode,
  type ConversationTurn,
} from "./src/types.ts";
import {
  EmptyModelResponseError,
  generateSkillResponse,
  generateSkillResponseStream,
  type StreamProgressEvent,
} from "./server/gemini.ts";
import { InboundRateLimiter } from "./server/resilience.ts";

export const MAX_MESSAGE_CHARS = 20_000;
export const MAX_HISTORY_TURNS = 50;
export const MAX_PART_CHARS = 100_000;
export const MAX_TOTAL_REQUEST_CHARS = 400_000;

export const generateRequestSchema = z
  .object({
    model: z.enum(ALLOWED_MODELS),
    message: z.string().trim().min(1, "Message cannot be empty").max(MAX_MESSAGE_CHARS),
    history: z
      .array(
        z.object({
          role: z.enum(["user", "model"]),
          parts: z.array(z.object({ text: z.string().min(1).max(MAX_PART_CHARS) })).min(1).max(1),
        })
      )
      .max(MAX_HISTORY_TURNS),
  })
  .superRefine((data, ctx) => {
    let totalChars = data.message.length;
    for (const turn of data.history) {
      for (const part of turn.parts) {
        totalChars += part.text.length;
      }
    }
    if (totalChars > MAX_TOTAL_REQUEST_CHARS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["history"],
        message: `Total conversation size exceeds ${MAX_TOTAL_REQUEST_CHARS} characters. Start a new conversation to continue.`,
      });
    }
  });

export interface ClassifiedApiError {
  status: number;
  code: ApiErrorCode;
  error: string;
}

export function classifyGenerationError(err: unknown): ClassifiedApiError {
  if (err instanceof EmptyModelResponseError || (err as { code?: string })?.code === "EMPTY_RESPONSE") {
    return {
      status: 502,
      code: "EMPTY_RESPONSE",
      error: "The AI model returned an empty response. Please rephrase your request and try again.",
    };
  }

  const status = (err as { status?: number })?.status;
  const msg = String((err as { message?: string })?.message || "");

  if (status === 429 || msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      code: "RATE_LIMITED",
      error: "Gemini API rate limit or quota exceeded.",
    };
  }

  if (
    status === 401 ||
    status === 403 ||
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("UNAUTHENTICATED") ||
    msg.includes("insufficient authentication scopes")
  ) {
    return {
      status: 502,
      code: "AUTH_ERROR",
      error: "Server Vertex AI credentials lack access.",
    };
  }

  return {
    status: 500,
    code: "INTERNAL_ERROR",
    error: "An internal server error occurred",
  };
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  maxConcurrent?: number;
  now?: () => number;
}

export function createSlidingWindowRateLimiter({
  windowMs,
  maxRequests,
  maxConcurrent = 2,
  now = () => Date.now(),
}: RateLimiterOptions) {
  const limiter = new InboundRateLimiter({
    windowMs,
    maxRequests,
    maxConcurrent,
    now,
  });

  return function checkRateLimit(
    key: string
  ): { allowed: boolean; retryAfterSec: number; reason?: "window" | "concurrent"; release: () => void } {
    const result = limiter.acquire(key, now());
    if (result.allowed === false) {
      return {
        allowed: false,
        retryAfterSec: result.retryAfterSeconds,
        reason: result.reason,
        release: () => {},
      };
    }
    return {
      allowed: true,
      retryAfterSec: 0,
      release: result.release,
    };
  };
}

async function defaultVerifyIdToken(idToken: string): Promise<{ uid: string }> {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
  const app = getApps().length > 0 ? getApps()[0] : initializeApp(projectId ? { projectId } : undefined);
  const decoded = await getAuth(app).verifyIdToken(idToken);
  return { uid: decoded.uid };
}

export interface ServerDeps {
  generate?: (model: AllowedModel, history: ConversationTurn[], message: string) => Promise<string>;
  generateStream?: (
    model: AllowedModel,
    history: ConversationTurn[],
    message: string,
    onProgress: (event: StreamProgressEvent) => void,
    signal?: AbortSignal
  ) => Promise<string>;
  verifyIdToken?: (idToken: string) => Promise<{ uid: string }>;
  rateLimit?: RateLimiterOptions;
  isProduction?: boolean;
}

const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self' https://apis.google.com",
  // Inline styles are required for motion/react and @number-flow/react runtime style props.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://*.googleusercontent.com",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com",
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

export function createApp(deps: ServerDeps = {}): Express {
  const app = express();
  const isProd = deps.isProduction ?? process.env.NODE_ENV === "production";
  const runGenerate = deps.generate ?? generateSkillResponse;
  const runGenerateStream = deps.generateStream ?? generateSkillResponseStream;
  const verifyIdToken = deps.verifyIdToken ?? defaultVerifyIdToken;
  const checkRateLimit = createSlidingWindowRateLimiter(
    deps.rateLimit ?? {
      windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000,
      maxRequests: Number(process.env.RATE_LIMIT_MAX_REQUESTS) || 15,
      maxConcurrent: Number(process.env.RATE_LIMIT_MAX_CONCURRENT) || 2,
    }
  );

  app.disable("x-powered-by");

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    // Allow Firebase Google Sign-In popup to communicate back to the opener window.
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    if (isProd) {
      res.setHeader("Content-Security-Policy", PRODUCTION_CSP);
    }
    if (req.path.startsWith("/api/")) {
      res.setHeader("Cache-Control", "no-store");
    }
    next();
  });

  app.use(express.json({ limit: "512kb" }));

  // API routes FIRST
  app.post("/api/generate", async (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const match = typeof authHeader === "string" ? /^Bearer\s+(.+)$/i.exec(authHeader.trim()) : null;
    if (!match) {
      res.status(401).json({
        error: "Authentication required. Please sign in to generate skills.",
        code: "UNAUTHENTICATED" satisfies ApiErrorCode,
      });
      return;
    }

    let uid: string;
    try {
      const verified = await verifyIdToken(match[1]);
      uid = verified.uid;
    } catch {
      res.status(401).json({
        error: "Your session expired or is invalid. Please sign in again.",
        code: "UNAUTHENTICATED" satisfies ApiErrorCode,
      });
      return;
    }

    const limitResult = checkRateLimit(uid);
    if (!limitResult.allowed) {
      res.setHeader("Retry-After", String(limitResult.retryAfterSec));
      res.status(429).json({
        error:
          limitResult.reason === "concurrent"
            ? "Too many simultaneous generations in progress. Please wait for your active request to finish."
            : "Too many generation requests. Please wait a moment and try again.",
        code: "RATE_LIMITED" satisfies ApiErrorCode,
      });
      return;
    }

    res.on("close", () => {
      limitResult.release();
    });

    const parsed = generateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      limitResult.release();
      const flattened = parsed.error.flatten();
      res.status(400).json({
        error: "Invalid request",
        code: "INVALID_REQUEST" satisfies ApiErrorCode,
        details: {
          formErrors: flattened.formErrors,
          fieldErrors: flattened.fieldErrors,
        },
      });
      return;
    }

    const { model, history, message } = parsed.data;
    const wantsStream = req.headers.accept?.includes("text/event-stream");

    if (wantsStream) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-store, no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      const abortController = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const writeEvent = (event: string, data: unknown) => {
        if (!res.writableEnded && !abortController.signal.aborted) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      try {
        const text = await runGenerateStream(
          model,
          history,
          message,
          (progress) => {
            writeEvent("progress", progress);
          },
          abortController.signal
        );
        if (!abortController.signal.aborted) {
          writeEvent("done", { text });
        }
      } catch (err: unknown) {
        if (!abortController.signal.aborted) {
          console.error("Gemini streaming generation error:", err);
          const classified = classifyGenerationError(err);
          writeEvent("error", {
            error: classified.error,
            code: classified.code,
            status: classified.status,
          });
        }
      } finally {
        limitResult.release();
        if (!res.writableEnded) {
          res.end();
        }
      }
      return;
    }

    try {
      const text = await runGenerate(model, history, message);
      res.json({ text });
    } catch (err: unknown) {
      console.error("Gemini generation error:", err);
      const classified = classifyGenerationError(err);
      if (classified.status === 429) {
        res.setHeader("Retry-After", "10");
      }
      res.status(classified.status).json({
        error: classified.error,
        code: classified.code,
      });
    } finally {
      limitResult.release();
    }
  });

  // Handle oversized JSON payloads and malformed JSON cleanly
  app.use((err: { type?: string; status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === "entity.too.large") {
      res.status(413).json({
        error: "Request payload too large. Start a new conversation to reduce history size.",
        code: "INVALID_REQUEST" satisfies ApiErrorCode,
      });
      return;
    }
    if (err?.status === 400 && err?.type === "entity.parse.failed") {
      res.status(400).json({
        error: "Malformed JSON payload",
        code: "INVALID_REQUEST" satisfies ApiErrorCode,
      });
      return;
    }
    next(err);
  });

  return app;
}

export async function startServer() {
  if (!process.env.GOOGLE_CLOUD_PROJECT) {
    throw new Error("GOOGLE_CLOUD_PROJECT environment variable must be set");
  }

  const isProd = process.env.NODE_ENV === "production";
  const app = createApp({ isProduction: isProd });
  const PORT = Number(process.env.PORT) || 3000;

  // Vite middleware for development (imported dynamically so the dev-only
  // `vite` package doesn't need to be installed in the production runtime image).
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const host = process.env.HOST || (isProd ? "0.0.0.0" : "127.0.0.1");
  app.listen(PORT, host, () => {
    console.log(`Server running on http://${host}:${PORT}`);
  });
}

const isMainModule =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  startServer();
}
