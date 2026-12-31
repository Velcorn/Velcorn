import json
import hashlib
import html
import textwrap
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
REPO_QUERY = """
query($login: String!, $name: String!, $id: ID!, $since: GitTimestamp!) {
  repository(owner: $login, name: $name) {
    pushedAt
    primaryLanguage { name }
    latestRelease { tagName publishedAt }
    defaultBranchRef {
      target {
        ... on Commit {
          history(since: $since, author: {id: $id}) { totalCount }
        }
      }
    }
  }
}
"""


def graphql(query, **variables):
    token = os.environ.get("GITHUB_TOKEN")
    if not token:
        raise SystemExit("Missing GITHUB_TOKEN")
    request = Request(
        "https://api.github.com/graphql",
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urlopen(request, timeout=30) as response:
        result = json.load(response)
    if result.get("errors"):
        raise SystemExit("GitHub GraphQL query failed")
    return result["data"]


def project_line(user, repo):
    name = repo["name"]
    path = f"{user}/{name}"
    line = f"- [{name}](https://github.com/{path})"
    if repo["latestRelease"]:
        line += (f" ![](https://img.shields.io/github/v/release/{path}"
                 "?label=&color=bd93f9&style=flat-square)")
    if repo["primaryLanguage"]:
        line += " · " + repo["primaryLanguage"]["name"]
    return line + " · " + repo["desc"] + repo.get("extra", "")


def now_line(repo, since):
    parts = [repo["note"]] if repo.get("note") else []
    release = repo["latestRelease"]
    if release and release["publishedAt"] >= since:
        parts.append(f"released {release['tagName']} ({release['publishedAt'][:10]})")
    elif repo["count"]:
        parts.append(f"{repo['count']} commits this month")
    return f"- {repo['name']}: " + (", ".join(parts) or "quiet lately")


def replace_section(text, name, lines):
    start, end = f"<!-- {name}:start -->", f"<!-- {name}:end -->"
    if text.count(start) != 1 or text.count(end) != 1:
        raise ValueError(f"Expected one pair of {name} markers")
    left = text.index(start) + len(start)
    right = text.index(end, left)
    return text[:left] + "\n" + "\n".join(lines) + "\n" + text[right:]


def now_panel(user, lines):
    # Generate a small static SVG with the same content as the old console block.
    # A hash in the URL invalidates GitHub's image cache only when content changes.
    rows = []
    for line in lines:
        label, sep, body = line.removeprefix("- ").partition(": ")
        if not sep:
            rows.append(("", line))
            continue
        chunks = textwrap.wrap(body, width=max(12, 57 - len(label)), break_long_words=True) or [""]
        rows.append((label, chunks[0]))
        rows.extend(("", part) for part in chunks[1:])
    height = 84 + 30 * len(rows)
    esc = html.escape
    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="720" height="{height}" viewBox="0 0 720 {height}" role="img">',
        '<title>Currently working on</title>',
        f'<desc>{esc("; ".join(lines))}</desc>',
        f'<rect x="1" y="1" width="718" height="{height-2}" rx="14" fill="#282A36" stroke="#44475A" stroke-width="2"/>',
        '<text xml:space="preserve" x="24" y="40" fill="#50FA7B" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="23" font-weight="600">$ <tspan fill="#F8F8F2">cat</tspan> <tspan fill="#BD93F9">now.txt</tspan></text>',
        '<path d="M24 55 H696" stroke="#44475A" stroke-width="1"/>'
    ]
    for i, (label, body) in enumerate(rows):
        y = 81 + i * 30
        if label:
            text = f'<tspan fill="#FF79C6">{esc(label)}</tspan><tspan fill="#6272A4">: </tspan>{esc(body)}'
            x = 25
        else:
            text = esc(body)
            x = 39
        svg.append(f'<text xml:space="preserve" x="{x}" y="{y}" fill="#F8F8F2" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="19">{text}</text>')
    svg.append("</svg>")
    payload = ("\n".join(svg) + "\n").encode("utf-8")
    asset = ROOT / "assets" / "dracula-now.svg"
    asset.parent.mkdir(exist_ok=True)
    if not asset.exists() or asset.read_bytes() != payload:
        asset.write_bytes(payload)
    digest = hashlib.sha256(payload).hexdigest()[:12]
    alt = esc("Currently working on: " + "; ".join(lines), quote=True)
    return [f'<img width="100%" alt="{alt}" src="https://raw.githubusercontent.com/{user}/{user}/main/assets/dracula-now.svg?v={digest}">']


def main():
    profile = json.loads((ROOT / "profile.json").read_text(encoding="utf-8"))
    user = profile["user"]
    since = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    user_id = graphql("query($login: String!) { user(login: $login) { id } }",
                      login=user)["user"]["id"]
    repos = profile["repos"]
    for repo in repos:
        data = graphql(REPO_QUERY, login=user, name=repo["name"], id=user_id, since=since)
        repo.update(data["repository"])
        branch = repo["defaultBranchRef"]
        repo["count"] = branch["target"]["history"]["totalCount"] if branch else 0
    repos.sort(key=lambda r: (r["count"], r["pushedAt"] or ""), reverse=True)

    now = now_panel(user, [now_line(r, since) for r in repos[:profile["now_count"]]])
    path = ROOT / "README.md"
    original = path.read_text(encoding="utf-8")
    updated = replace_section(original, "now", now)
    updated = replace_section(updated, "projects", [project_line(user, r) for r in repos])
    if updated != original:
        path.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    main()
