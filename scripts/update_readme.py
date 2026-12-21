import json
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
                 "?label=&color=6e40c9&style=flat-square)")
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

    now = ["```console", "$ cat now.txt"]
    now.extend(now_line(r, since) for r in repos[:profile["now_count"]])
    now.append("```")
    path = ROOT / "README.md"
    original = path.read_text(encoding="utf-8")
    updated = replace_section(original, "now", now)
    updated = replace_section(updated, "projects", [project_line(user, r) for r in repos])
    if updated != original:
        path.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    main()
