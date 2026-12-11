// Minimal GitHub REST client for one JSON file in one repository.
// The token is passed in at runtime and never logged, rendered or included in errors.

const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(message, { status = 0, kind = "error" } = {}) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    this.kind = kind; // "auth" | "permission" | "not_found" | "rate_limit" | "conflict" | "network" | "invalid" | "error"
  }
}

export function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function decodeBase64Utf8(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ""));
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const encPath = (p) => p.split("/").filter(Boolean).map(encodeURIComponent).join("/");

/** Best guess of owner/repo when served from GitHub Pages (<owner>.github.io/<repo>/). */
export function detectPagesRepo(loc = globalThis.location) {
  if (!loc || !/\.github\.io$/i.test(loc.hostname)) return null;
  const owner = loc.hostname.split(".")[0];
  const first = loc.pathname.split("/").filter(Boolean)[0];
  return { owner, repo: first || `${owner}.github.io` };
}

export class GitHubClient {
  /** @param {{owner:string, repo:string, branch?:string, path:string, token?:string|null, fetchImpl?:Function}} opts */
  constructor({ owner, repo, branch = "main", path, token = null, fetchImpl }) {
    this.owner = (owner || "").trim();
    this.repo = (repo || "").trim();
    this.branch = (branch || "main").trim();
    this.path = (path || "data/inventory.json").trim().replace(/^\/+/, "");
    this.#token = token || null;
    this.fetch = fetchImpl || globalThis.fetch.bind(globalThis);
  }
  #token;

  get configured() { return Boolean(this.owner && this.repo && this.path); }
  get authenticated() { return Boolean(this.#token); }

  #scrub(text) {
    let s = String(text ?? "");
    if (this.#token) s = s.split(this.#token).join("•••");
    return s.replace(/(gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}/g, "•••");
  }

  async #request(method, url, body) {
    const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    if (this.#token) headers.Authorization = `Bearer ${this.#token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await this.fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" });
    } catch {
      throw new GitHubError("Network error — couldn't reach GitHub. Check your connection and try again.", { kind: "network" });
    }
    let data = null;
    const text = await res.text();
    if (text) { try { data = JSON.parse(text); } catch { data = null; } }
    if (!res.ok) throw this.#toError(res, data, method);
    return data;
  }

  #toError(res, data, method) {
    const ghMsg = this.#scrub(data?.message || "");
    const remaining = res.headers?.get?.("x-ratelimit-remaining");
    switch (res.status) {
      case 401:
        return new GitHubError("GitHub rejected the token. It may be mistyped, expired or revoked.", { status: 401, kind: "auth" });
      case 403:
      case 429:
        if (remaining === "0" || /rate limit/i.test(ghMsg)) {
          return new GitHubError("GitHub API rate limit reached. Wait a few minutes, or connect a token for a higher limit.", { status: res.status, kind: "rate_limit" });
        }
        return new GitHubError(
          method === "PUT"
            ? "The token can read but not write. Give it “Contents: Read and write” on this repository."
            : "The token doesn't have access to this repository's contents.",
          { status: res.status, kind: "permission" });
      case 404:
        return new GitHubError(`Not found on GitHub (${this.owner}/${this.repo}, branch “${this.branch}”). Check the repository settings — or the token can't see this repository.`, { status: 404, kind: "not_found" });
      case 409:
        return new GitHubError("The inventory changed on GitHub since it was loaded.", { status: 409, kind: "conflict" });
      case 422:
        if (/sha/i.test(ghMsg)) return new GitHubError("The inventory changed on GitHub since it was loaded.", { status: 422, kind: "conflict" });
        return new GitHubError(`GitHub refused the request: ${ghMsg || "invalid request"}.`, { status: 422, kind: "invalid" });
      default:
        return new GitHubError(`GitHub error ${res.status}${ghMsg ? `: ${ghMsg}` : ""}.`, { status: res.status, kind: "error" });
    }
  }

  get #repoUrl() { return `${API}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`; }
  get #fileUrl() { return `${this.#repoUrl}/contents/${encPath(this.path)}`; }

  /** Validate the token and repository access. Returns non-secret details only. */
  async validate() {
    if (!this.#token) throw new GitHubError("Enter a token first.", { kind: "auth" });
    if (!this.configured) throw new GitHubError("Set the repository owner and name in Settings first.", { kind: "invalid" });
    const user = await this.#request("GET", `${API}/user`);
    const repo = await this.#request("GET", this.#repoUrl);
    return { login: user?.login || "unknown", repoFullName: repo?.full_name, private: Boolean(repo?.private), defaultBranch: repo?.default_branch };
  }

  /** Read and parse the JSON file. Returns {json, sha} or {notFound:true}. */
  async readJson() {
    try {
      const data = await this.#request("GET", `${this.#fileUrl}?ref=${encodeURIComponent(this.branch)}`);
      if (!data || Array.isArray(data) || data.type !== "file") throw new GitHubError(`“${this.path}” is not a file.`, { kind: "invalid" });
      let raw;
      if (data.content) raw = decodeBase64Utf8(data.content);
      else if (data.download_url) raw = await (await this.fetch(data.download_url, { cache: "no-store" })).text();
      else throw new GitHubError("GitHub returned an empty file.", { kind: "invalid" });
      let json;
      try { json = JSON.parse(raw); } catch { throw new GitHubError(`“${this.path}” on GitHub is not valid JSON.`, { kind: "invalid" }); }
      return { json, sha: data.sha };
    } catch (err) {
      if (err instanceof GitHubError && err.kind === "not_found") return { notFound: true };
      throw err;
    }
  }

  /** Create or update the file. Pass sha=null only when creating. Returns the new sha. */
  async writeJson(json, sha, message) {
    if (!this.#token) throw new GitHubError("Connect a GitHub token to save changes.", { kind: "auth" });
    const body = {
      message: message || "Update inventory",
      content: encodeBase64Utf8(JSON.stringify(json, null, 2) + "\n"),
      branch: this.branch,
    };
    if (sha) body.sha = sha;
    const data = await this.#request("PUT", this.#fileUrl, body);
    return data?.content?.sha;
  }
}
