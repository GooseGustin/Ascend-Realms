// Serves the side panel spike page on loopback, so it has the same kind of origin as the app tab
// (http://127.0.0.1:<port>). Throwaway code for issue #8.
const page = Bun.file(new URL("./page/index.html", import.meta.url));
const port = Number(process.env.PORT ?? 5199);

Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }),
});

console.log(`Side panel spike page: http://127.0.0.1:${port}/`);
