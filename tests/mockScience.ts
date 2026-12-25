import { vi } from "vitest";
import { capabilities } from "../worker/agent/plan";

// Simulate a primary outage immediately after the first validated PubChem lookup.
export function mockProviderOutage(backup = "groq", failAt = 4) {
  const mock = mockScience();
  const original = mock.getMockImplementation()!;
  let calls = 0;
  mock.mockImplementation(async (url, init) => {
    if (url.includes("googleapis.com") && ++calls >= failAt) return new Response(null, { status: 503 });
    if (new URL(url).hostname !== (backup === "groq" ? "api.groq.com" : "api.cerebras.ai")) return original(url, init);
    const body = JSON.parse(String(init.body));
    const next = await original("https://googleapis.com", { body: JSON.stringify({
      tools: body.tools, contents: [{ parts: [{ text: body.messages[1].content }] }],
    }) });
    const parts = (await next.json()).candidates[0].content.parts;
    const message = body.tools ? { role: "assistant", tool_calls: parts.map(
      (part: { functionCall: { name: string; args: unknown } }) => ({
        type: "function", id: crypto.randomUUID(),
        function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args) },
      })) } : { role: "assistant", content: parts[0].text };
    return Response.json({ choices: [{ finish_reason: body.tools ? "tool_calls" : "stop", message }],
      usage: { total_tokens: 100 } });
  });
  return mock;
}

export function mockScience(hook?: (stage: string) => void) {
  const steps = ["a", "b"].map((input, i) => ({
    id: "s" + (i + 1), capability: "inspect", input, dependencies: [], ...capabilities.inspect,
  }));
  const turns = [["inspect:a", "inspect:b"], ["pubchemIdentity:a"], ["pubchemSafety:a"], ["niosh:a"], ["finish:request"]];
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("googleapis.com")) {
      const body = JSON.parse(String(init.body));
      const data = JSON.parse(body.contents[0].parts[0].text);
      hook?.(body.tools ? "turn" : data.trigger ? "revision" : "plan");
      const { id, parentVersion, trigger, observation, graph, choices } = data;
      const proposal = trigger && choices.length === 1 && choices[0].change.require === "niosh"
        && graph.steps.every((step: { id: string }) => data.completed.includes(step.id)) ? choices[0].change : trigger ? { id, parentVersion, trigger, observation, graph, ...choices[0],
        completion: "validate then request human review" } : { steps, research: { a: "pubchem", b: "none" } };
      const parts = body.tools ? turns.shift()!.map((item, i) => {
        const [name, input] = item.split(":");
        return { functionCall: { name, args: { input } }, ...(i ? {} : { thoughtSignature: "opaque-signature" }) };
      }) : [{ text: JSON.stringify(proposal) }];
      return Response.json({ candidates: [{ finishReason: "STOP", content: { role: "model", parts } }],
        usageMetadata: { totalTokenCount: 100 } });
    }
    hook?.("read");
    if (url.includes("/property/")) return Response.json({ PropertyTable: { Properties: [
      { CID: 702, Title: "Mock identity", MolecularFormula: "C2H6O" },
    ] } });
    if (url.includes("Safety%20")) return Response.json({ Record: { RecordNumber: 702, Section: [] } });
    const entry = (label: string, value: string) =>
      '<div class="card-title h6">' + label + '</div><div class="card-body"><div class="card-text">' + value + "</div></div>";
    return new Response(url.endsWith("cas.html")
      ? '<tr><td>64-17-5</td><td><a href="npgd0262.html">Mock</a></td></tr>'
      : entry("CAS No.", "64-17-5") + entry("Exposure Routes", "fixture"));
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
