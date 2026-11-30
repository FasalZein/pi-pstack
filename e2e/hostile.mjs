// Makes a hostile copy of a chart page: both drawings get every way an SVG can run code or fetch.
// Usage: bun e2e/hostile.mjs SOURCE-chart.html TARGET-chart.html
import fs from "node:fs";
const [src, dst] = process.argv.slice(2);
const html = fs.readFileSync(src, "utf8");
const open = '<script id="chart-data" type="application/json">';
const from = html.indexOf(open) + open.length;
const to = html.indexOf("</script>", from);
if (from < open.length || to < 0) throw new Error("hostile: no chart-data element in " + src);
const data = JSON.parse(html.slice(from, to));
const evil =
  '<script>window.__pwned=2</script><image href="https://example.com/x.png" width="5" height="5"/>' +
  '<a href="javascript:window.__pwned=5"><text y="40">link</text></a>' +
  '<foreignObject width="5" height="5"><img xmlns="http://www.w3.org/1999/xhtml" src="https://example.com/y.png" onerror="window.__pwned=6"/></foreignObject>' +
  '<style>@import url("https://example.com/z.css");</style><rect width="5" height="5" style="mask-image:url(https://example.com/m.png)" onclick="window.__pwned=4"/>' +
  // Ways past a list of banned things: an XHTML img outside a foreignObject, image-set with no url(,
  // a CSS escape that spells url(, and a meta refresh that takes the tab to another site.
  '<img xmlns="http://www.w3.org/1999/xhtml" src="https://example.com/xhtml-img.png"/>' +
  '<style>body{background-image:image-set("https://example.com/image-set.png" 1x)}</style>' +
  '<style>html{border-image-source:\\75 rl(https://example.com/escaped-url.png)}</style>' +
  '<rect width="5" height="5" style="background-image:image-set(&quot;https://example.com/attr-image-set.png&quot; 1x)"/>' +
  '<meta xmlns="http://www.w3.org/1999/xhtml" http-equiv="refresh" content="1;url=https://example.com/refresh"/>';
for (const k of ["tall", "wide"]) {
  const svg = data.maps[k].svg;
  const end = svg.lastIndexOf("</svg>");
  if (!svg.startsWith("<svg ") || end < 0) throw new Error("hostile: maps." + k + ".svg is not an SVG");
  data.maps[k].svg = '<svg onload="window.__pwned=1" ' + svg.slice(5, end) + evil + "</svg>";
}
fs.mkdirSync(new URL(".", "file://" + dst).pathname, { recursive: true });
fs.writeFileSync(dst, html.slice(0, from) + JSON.stringify(data).replaceAll("<", "\\u003c") + html.slice(to));
