import { z } from "zod";
import { autonomousGeminiKey, type AIConfig } from "../ai";
import { defaultGeminiModel, GeminiFailure } from "../gemini";
import { parseJson, readBytes } from "../http";
import type { AgentExecutionState, Checkpoint } from "./controller";
import { AgentError } from "./plan";
import type { NativeBudget, ScienceSession } from "./tools";

export const models = { gemini: defaultGeminiModel, groq: "openai/gpt-oss-120b", cerebras: "qwen-3.8-27b" } as const;
export const lite = "gemini-3.5-flash-lite";
export function routes(config: AIConfig) {
  const allowed = config.QUALIFIED_MODELS?.split(",").map(s => s.trim()) ?? [];
  const candidates = [models.gemini, lite, models.groq, models.cerebras].filter(model =>
    model === models.gemini || (allowed.includes(model) &&
      (model === lite || (model === models.groq ? config.GROQ_API_KEY : config.CEREBRAS_API_KEY)?.trim())));
  return candidates.sort((a,b) => Number(b === config.PRIMARY_MODEL) - Number(a === config.PRIMARY_MODEL));
}
export function vendor(model: string) {
  return model === models.groq ? "groq" : model === models.cerebras ? "cerebras" : "gemini";
}
type Provider = keyof typeof models;
export interface Recovery {
  state: AgentExecutionState;
  deadline: number;
  checkpoint: Checkpoint;
  budget: NativeBudget;
  session?: ScienceSession;
}
const endpoints = {
  gemini: "https://generativelanguage.googleapis.com/v1beta/models/" + defaultGeminiModel + ":generateContent",
  groq: "https://api.groq.com/openai/v1/chat/completions",
  cerebras: "https://api.cerebras.ai/v1/chat/completions",
};
const chatReply = z.object({
  usage: z.object({ total_tokens: z.int().positive() }),
  choices: z.array(z.object({
    finish_reason: z.enum(["stop", "tool_calls"]),
    message: z.object({ role: z.literal("assistant"), content: z.string().nullish(),
      tool_calls: z.array(z.object({ id: z.string().min(1).max(256), type: z.literal("function"),
        function: z.object({ name: z.string().max(64), arguments: z.string() }) })).max(15).nullish() }),
  })).length(1),
});

// Each backup turn starts from validated state. Never forward signed history or free-text model output.
function chatParameters(parameters:object) {
  // Convert only the trusted server declarations. Retain optional joint fields on failover.
  return JSON.parse(JSON.stringify(parameters,(key,value)=>
    key==="type" && typeof value==="string" ? value.toLowerCase() : value));
}

function chatBody(provider: Exclude<Provider, "gemini">, original: string, context: unknown) {
  const { systemInstruction, tools, generationConfig } = JSON.parse(original);
  const mode = tools ? {
    tool_choice: "required",
    tools: tools[0].functionDeclarations.map((d: { name: string; description: string;
      parameters: { properties: { input: { enum: string[] } } } }) => ({
      type: "function", function: { name: d.name, description: d.description,
        parameters: { ...chatParameters(d.parameters), additionalProperties: false } },
    })),
  } : { response_format: { type: "json_schema", json_schema: {
    name: "assessment_plan", strict: false, schema: generationConfig.responseJsonSchema,
  } } };
  return JSON.stringify({ model: models[provider], reasoning_effort: provider === "groq" ? "low" : "none",
    max_completion_tokens: generationConfig.maxOutputTokens, ...mode,
    messages: [{ role: "system", content: provider === "groq" && tools
      ? systemInstruction.parts[0].text.replace("Submit independent calls together.", "Select exactly one ready function.")
      : systemInstruction.parts[0].text },
      { role: "user", content: JSON.stringify(context) }] });
}

function normalize(raw: unknown, native: boolean) {
  const result = chatReply.safeParse(raw);
  if (!result.success) throw new GeminiFailure("AI_INVALID_RESPONSE");
  const { finish_reason, message } = result.data.choices[0];
  if (native ? finish_reason !== "tool_calls" || !message.tool_calls?.length
    : finish_reason !== "stop" || message.tool_calls?.length || !message.content) {
    throw new GeminiFailure("AI_INVALID_RESPONSE");
  }
  const parts = native ? message.tool_calls!.map(call => {
    let args: unknown;
    try { args = JSON.parse(call.function.arguments); } catch { throw new GeminiFailure("AI_INVALID_RESPONSE"); }
    return { functionCall: { id: call.id, name: call.function.name, args } };
  }) : [{ text: message.content }];
  return { candidates: [{ finishReason: "STOP", content: { role: "model", parts } }],
    usageMetadata: { totalTokenCount: result.data.usage.total_tokens } };
}

export function retryAfter(value: string | null, now: number) {
  if (!value) return 0;
  if (/^\d+(\.\d+)?$/.test(value.trim())) return Math.ceil(Number(value) * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    function stop() { clearTimeout(timer); reject(new GeminiFailure("AI_TIMEOUT")); }
    signal.addEventListener("abort", stop, { once: true });
  });
}

export async function sendModel(config: AIConfig, original: string, signal: AbortSignal, context: unknown,
  bytes: number, requestBytes: number | undefined, native: boolean, recovery?: Recovery) {
  const keys = { gemini: autonomousGeminiKey(config), groq: config.GROQ_API_KEY?.trim(),
    cerebras: config.CEREBRAS_API_KEY?.trim() };
  if (!keys.gemini) throw new GeminiFailure("AI_CONFIGURATION");
  const providers = (["gemini", "groq", "cerebras"] as const).filter(p => keys[p]);
  const state = recovery?.state;
  let provider: Provider = state?.provider ?? "gemini";
  const until = Math.min(recovery?.deadline ?? Infinity, Date.now() + 30_000);
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if (Date.now() >= until) throw new AgentError("BUDGET");
    const body = provider === "gemini" ? original : chatBody(provider, original,
      recovery && state ? { ...context as object, remaining: {
        calls: recovery.budget.calls - state.calls, tokens: recovery.budget.tokens - state.tokens,
        functions: recovery.budget.functions - state.functionCalls,
        external: recovery.budget.external - (recovery.session?.requests ?? 0),
        ms: Math.max(0, recovery.deadline - Date.now()),
      } } : context);
    if (requestBytes && new TextEncoder().encode(body).length > requestBytes) throw new AgentError("BUDGET");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (provider === "gemini") headers["x-goog-api-key"] = keys.gemini;
    else headers.Authorization = "Bearer " + keys[provider];
    let response: Response | undefined;
    try {
      const endpoint = state?.resume?.model === lite ? endpoints.gemini.replace(defaultGeminiModel, lite) : endpoints[provider];
      response = await fetch(endpoint, { method: "POST", redirect: "manual", headers, signal, body });
    } catch (error) {
      if (state?.resume && (signal.aborted || error instanceof TypeError ||
          (error instanceof Error && error.name === "TimeoutError"))) {
        state.resume.reason = signal.aborted || (error instanceof Error && error.name === "TimeoutError")
          ? "timeout" : "network";
        throw new GeminiFailure("AI_TIMEOUT");
      }
      // Only known pre-connection failures are safe. A lost response may already have consumed tokens.
      const cause = (error as { cause?: { code?: string } })?.cause?.code;
      if (!cause || !["EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT", "ENETUNREACH"].includes(cause)) {
        if (state && (error instanceof TypeError || signal.aborted)) state.intervention = true;
        throw error;
      }
    }
    if (response?.ok) {
      const raw = await readBytes(response, bytes);
      if (state?.resume && signal.aborted) throw new GeminiFailure("AI_TIMEOUT");
      signal.throwIfAborted();
      if (raw instanceof Response) {
        if (raw.status === 413) throw new AgentError("BUDGET");
        throw new GeminiFailure("AI_INVALID_RESPONSE");
      }
      const envelope = parseJson(raw);
      if (attempt) state?.events.push({ type: "continuing_assessment" });
      return provider === "gemini" ? envelope : normalize(envelope, native);
    }
    if (state?.resume && response && [400,413,429,502,503,504].includes(response.status)) {
      const bytes = [400,429].includes(response.status) ? await readBytes(response, 8192) : null;
      const detail = bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : "";
      const contextLimit = response.status === 413 || (response.status === 400 &&
        /context_length_exceeded|context window|input token count.*exceeds/i.test(detail));
      if (response.status !== 400 || contextLimit) {
        const now = Date.now();
        const delay = retryAfter(response.headers.get("Retry-After"), now);
        const daily = response.status === 429 && /per.day|daily|PerDay/i.test(detail);
        state.resume.cooldown = now + Math.min(86400000, Math.max(delay, daily ? 86400000 : 60000));
        state.resume.reason = contextLimit ? "context" : daily ? "daily" : "http_" + response.status;
        throw new GeminiFailure(response.status === 429 ? "AI_RATE_LIMITED" : "AI_UNAVAILABLE");
      }
    }
    if (state?.resume && response && response.status >= 500) state.resume.reason = "http_" + response.status;
    void response?.body?.cancel().catch(() => {});
    const status = response?.status;
    if (status !== undefined && ![429, 502, 503, 504].includes(status)) {
      throw new GeminiFailure([400, 401, 403, 404].includes(status) ? "AI_CONFIGURATION" : "AI_UNAVAILABLE");
    }
    const failure = new GeminiFailure(status === 429 ? "AI_RATE_LIMITED" : "AI_UNAVAILABLE");
    if (!recovery || !state || state.resume) throw failure;
    state.events.push({ type: "temporary_ai_interruption" });
    const { budget, checkpoint, session } = recovery;
    const revision = state.phase === "replanning";
    const jittered = 400 * 2 ** attempt + Math.floor(Math.random() * 250);
    const delay = Math.max(retryAfter(response?.headers.get("Retry-After") ?? null, Date.now()), jittered);
    const backups = providers.slice(providers.indexOf(provider) + 1);
    const switchNow = backups.length && (backups.length >= 2 - attempt || Date.now() + delay + 1000 >= until);
    const wait = switchNow ? jittered : delay;
    if (attempt >= 2 || state.calls + (revision ? 3 : 1) > budget.calls || state.tokens >= budget.tokens ||
        (revision && state.replanCalls >= budget.replanCalls) || Date.now() + wait + 1000 >= until) {
      state.intervention = true;
      state.events.push({ type: backups.length ? "recovery_budget_exhausted" : "all_providers_temporarily_unavailable" });
      throw failure;
    }
    await pause(wait, signal);
    signal.throwIfAborted();
    if (Date.now() + 1000 >= until) throw new AgentError("BUDGET");
    if (switchNow) provider = backups[0];
    state.events.push({ type: switchNow ? "switching_to_backup_provider" : "retrying_ai_request" });
    state.provider = provider;
    state.calls++;
    if (revision) state.replanCalls++;
    await checkpoint(state, "model_reserved", session);
  }
}
