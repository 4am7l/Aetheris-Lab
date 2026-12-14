import { vi } from "vitest";
import { capabilities } from "../worker/agent/plan";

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
      const proposal = trigger ? { id, parentVersion, trigger, observation, graph, ...choices[0],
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
