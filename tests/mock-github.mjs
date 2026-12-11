// In-memory fake of the GitHub REST endpoints the app uses. Test-only.
import { createHash } from "node:crypto";

export function createMockGitHub({ token = "github_pat_TESTTOKEN_1234567890", owner = "me", repo = "home-cocktail-book", files = {}, canWrite = true, login = "tester" } = {}) {
  const store = new Map(); // path -> {content (string), sha}
  const sha = (s) => createHash("sha1").update(s).digest("hex");
  for (const [p, content] of Object.entries(files)) store.set(p, { content, sha: sha(content) });
  const log = [];

  const json = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  });

  async function fetchImpl(url, opts = {}) {
    const u = new URL(url);
    const method = (opts.method || "GET").toUpperCase();
    const auth = opts.headers?.Authorization;
    log.push({ method, path: u.pathname, auth: Boolean(auth) });
    if (u.hostname !== "api.github.com") throw new Error(`unexpected host ${u.hostname}`);
    if (auth && auth !== `Bearer ${token}`) return json(401, { message: "Bad credentials" });

    if (u.pathname === "/user") return auth ? json(200, { login }) : json(401, { message: "Requires authentication" });
    const repoBase = `/repos/${owner}/${repo}`;
    if (u.pathname === repoBase) return json(200, { full_name: `${owner}/${repo}`, private: true, default_branch: "main" });
    if (!u.pathname.startsWith(`${repoBase}/contents/`)) return json(404, { message: "Not Found" });
    if (!auth) return json(404, { message: "Not Found" }); // private repo

    const path = decodeURIComponent(u.pathname.slice(`${repoBase}/contents/`.length));
    if (method === "GET") {
      const f = store.get(path);
      if (!f) return json(404, { message: "Not Found" });
      return json(200, { type: "file", sha: f.sha, encoding: "base64", content: Buffer.from(f.content, "utf8").toString("base64") });
    }
    if (method === "PUT") {
      if (!canWrite) return json(403, { message: "Resource not accessible by personal access token" });
      const body = JSON.parse(opts.body);
      const f = store.get(path);
      if (f && !body.sha) return json(422, { message: "Invalid request.\n\n\"sha\" wasn't supplied." });
      if (f && body.sha !== f.sha) return json(409, { message: `${path} does not match ${body.sha}` });
      const content = Buffer.from(body.content, "base64").toString("utf8");
      const next = { content, sha: sha(content + Date.now() + Math.random()) };
      store.set(path, next);
      return json(f ? 200 : 201, { content: { sha: next.sha, path } });
    }
    return json(405, { message: "Method not allowed" });
  }

  return {
    fetchImpl, log, token,
    read: (p) => JSON.parse(store.get(p).content),
    has: (p) => store.has(p),
    /** Simulate another device writing the file. */
    externalWrite(p, mutate) {
      const doc = JSON.parse(store.get(p).content);
      mutate(doc);
      const content = JSON.stringify(doc, null, 2);
      store.set(p, { content, sha: sha(content + "ext" + Math.random()) });
    },
  };
}
