// Quick clicks with Gemini 3.5 Flash-Lite: one look at the live screen frame -> one click.
// Race on real websites (Dec 2026): 11/12 right clicks, ~0.8 s; Claude's screenshot loop takes 2-4 s for the same.
// Goes through the Vercel AI Gateway with the app's one Vercel key (Ori's own Google key is stored in Vercel).

export const GEMINI_CLICK_MODEL = "gemini-3.5-flash-lite";

/** Where to click for `task` on this screenshot. Returns { x, y, ms } in screenshot pixels, or null (not visible / unsure / error). */
/** apiKey = the Vercel AI Gateway key. */
export async function geminiPoint(apiKey, { data, media = "image/jpeg", width, height }, task, { timeoutMs = 4000 } = {}) {
  if (!apiKey) return null;
  const t0 = performance.now();
  try {
    const res = await fetch("https://ai-gateway.vercel.sh/v1/messages", {
      method: "POST", headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: `google/${GEMINI_CLICK_MODEL}`, max_tokens: 120, temperature: 0,
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: media, data } },
          { type: "text", text: `On this computer screen, the user wants to: "${task}". Point to exactly where the mouse should click. ` +
            `Answer only with JSON [{"point": [y, x], "label": "<what you clicked>"}] where y and x are normalized to 0-1000. ` +
            `If the thing to click is not visible on the screen, or the request needs more than one click or typing, answer []` },
        ] }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 160)}`);
    const d = await res.json();
    const text = (d.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const m = /"point"\s*:\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\][^}]*?(?:"label"\s*:\s*"([^"]*)")?/.exec(text);
    if (!m) return null;
    const y = Number(m[1]), x = Number(m[2]);
    if (!(x >= 0 && x <= 1000 && y >= 0 && y <= 1000)) return null;
    return { x: Math.round((x / 1000) * width), y: Math.round((y / 1000) * height), label: m[3] || "", ms: Math.round(performance.now() - t0) };
  } catch (e) {
    return { error: e.message };
  }
}
