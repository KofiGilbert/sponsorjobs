// The shared e-mail look (src/email_layout.ts): text only, escaped, one button, the mark.
import { describe, expect, it } from "vitest";
import { emailHtml, esc, LOGO_URL } from "../src/email_layout";

describe("emailHtml", () => {
  it("escapes every part, so nothing passed in becomes markup", () => {
    const h = emailHtml({ preheader: "<p>", heading: "<script>x</script>", lines: ["a & b \"c\""],
                          button: { label: "Go<", url: "https://x.y/?a=1&b=\"2\"" }, footnote: "'f'" });
    expect(h).not.toContain("<script>");
    expect(h).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(h).toContain("a &amp; b &quot;c&quot;");
    expect(h).toContain('href="https://x.y/?a=1&amp;b=&quot;2&quot;"');
    expect(esc("'")).toBe("&#39;");
  });
  it("has the mark, the heading, the code box only when asked, and no button unless given", () => {
    const h = emailHtml({ preheader: "p", heading: "Your sign-in code", code: "123456", lines: ["x"] });
    expect(h).toContain(LOGO_URL);
    expect(h).toContain(">123456</p>");
    expect(h).not.toContain("border-radius:999px;background");
    expect(emailHtml({ preheader: "p", heading: "h", lines: [] })).not.toContain("letter-spacing:8px");
  });
});
