import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { expect } from "vitest";
import worker, { type Env } from "../worker";
import { onRequest } from "../admin/functions/api/admin/[[route]]";
import type { CreatedReceipt } from "../src/domain";

// Serve built assets in memory. All API requests run through the actual Worker and local D1.
export async function inspectInBrowser(env: Env, receipt: CreatedReceipt, session: string, outcome:{en:string;ar:string}) {
  const browser = await chromium.launch({ executablePath: process.env.AETHERIS_TEST_CHROMIUM });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const origin = env.ADMIN_ORIGIN!;
    const site = "https://example.test";
    await context.addCookies([{ name: "__Host-aetheris-session", value: session.split("=")[1],
      url: origin, httpOnly: true, secure: true, sameSite: "Strict" }]);
    await context.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (![site, origin].includes(url.origin)) return route.abort();
      if (url.pathname.startsWith("/api/")) {
        const request = new Request(url, { method: req.method(), headers: await req.allHeaders(), body: req.postData() });
        const response = url.origin === origin
          ? await onRequest({ request, env: { ...env, AETHERIS_API: { fetch: r => worker.fetch(r, env) } } })
          : await worker.fetch(request, env);
        return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
      }
      const root = url.origin === origin ? "admin/dist" : "dist";
      if (req.isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: readFileSync(root + "/index.html") });
      if (/^\/[\w./-]+\.(?:css|js|png|woff2|svg)$/.test(url.pathname)) return route.fulfill({ path: root + url.pathname });
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(35_000);
    await page.goto(origin + "/requests/" + receipt.id);
    await page.getByRole("heading",{name:"Expected Mixture Outcome"}).waitFor();
    await page.getByRole("button",{name:"Expand all"}).first().click();
    const panel = page.locator(".agent-activity");
    await panel.getByText("Current plan", { exact: true }).waitFor();
    await panel.getByText("Recent events").waitFor();
    await panel.getByText(/human review required/).waitFor();
    expect(await panel.locator("a").count()).toBeGreaterThan(0);
    await page.getByText("العربية", { exact: true }).click();
    await panel.getByText("الخطة الحالية").waitFor();
    expect(await page.locator("html").getAttribute("dir")).toBe("rtl");
    await page.addInitScript(r => localStorage.setItem("aetheris.receipt.v1." + r.id, JSON.stringify(r)), receipt);
    await page.goto(site + "/requests/" + receipt.id + "/receipt");
    const result=page.locator(".approved-result");
    await result.getByRole("heading",{name:"Expected Mixture Outcome"}).waitFor();
    await result.getByText(outcome.en,{exact:true}).first().waitFor();
    if(process.env.AETHERIS_SCREENSHOTS) await result.screenshot({path:"../../outputs/mixture-en.png"});
    await result.getByRole("button",{name:"Expand all"}).click();
    await result.getByText("Mixture evidence required").waitFor();
    await result.getByRole("button",{name:"Collapse all"}).click();
    await page.getByText("العربية",{exact:true}).click();
    await result.getByText("النتيجة المتوقعة لدمج المحلولين").waitFor();
    await result.getByText(outcome.ar,{exact:true}).first().waitFor();
    await page.setViewportSize({width:390,height:900});
    await page.waitForTimeout(350);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if(process.env.AETHERIS_SCREENSHOTS) await result.screenshot({path:"../../outputs/mixture-ar.png"});
    await page.emulateMedia({media:"print"});
    expect(await result.getByText("Mixture evidence required").isVisible()).toBe(true);
    const pdf=await page.pdf(process.env.AETHERIS_SCREENSHOTS?{path:"../../outputs/mixture-sample.pdf"}:{});
    expect(pdf.subarray(0,4).toString()).toBe("%PDF");
    expect(await page.locator(".agent-activity").count()).toBe(0);
  } finally { await browser.close(); }
}
