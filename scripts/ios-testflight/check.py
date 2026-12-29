"""Only build a published release whose protected merge exactly matches its tested tree."""
import json
import os
import re
import subprocess

REPO = "SwordInfra/Orna"


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}"]))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify(tag, build, main):
    require(re.fullmatch(r"ios-v[0-9]+\.[0-9]+\.[0-9]+", tag), "Expected ios-vX.Y.Z")
    require(re.fullmatch(r"[1-9][0-9]{0,8}", build), "Expected numeric build")
    release = api("releases/tags/" + tag)
    ref = api("git/ref/tags/" + tag)["object"]
    commit = ref["sha"]
    require(release["prerelease"] and not release["draft"] and ref["type"] == "commit"
            and release["target_commitish"] == commit, "Expected published iOS prerelease")
    require(api(f"compare/{commit}...{main}?per_page=1")["status"] in ("identical", "ahead"),
            "Release is outside main")
    prs = [pr for pr in api(f"commits/{commit}/pulls")
           if pr["merged_at"] and pr["merge_commit_sha"] == commit
           and pr["base"]["ref"] == "main" and pr["head"]["repo"]["full_name"] == REPO
           and pr["head"]["ref"] == "release/ios-" + tag[5:]]
    require(len(prs) == 1, "Missing merged release PR")
    head = prs[0]["head"]["sha"]
    require(api("git/commits/" + head)["tree"]["sha"] == api("git/commits/" + commit)["tree"]["sha"],
            "PR and release trees differ")
    page = api(f"commits/{head}/check-runs?filter=latest&per_page=100")
    checks = page["check_runs"]
    require(page["total_count"] == len(checks) and all(c["conclusion"] == "success" for c in checks),
            "New, failed, skipped or incomplete checks")
    jobs = [c["name"] for c in checks if c["app"]["slug"] == "github-actions"]
    require("reader" in jobs and "simulator" in jobs and jobs.count("validate") >= 2,
            "Missing iOS or extension checks")
    runs = api(f"actions/runs?head_sha={head}&per_page=100")["workflow_runs"]
    passed = {(r["path"], r["event"]) for r in runs
              if r["head_sha"] == head and r["conclusion"] == "success"}
    require({(".github/workflows/ios.yml", "pull_request"),
             (".github/workflows/validate.yml", "pull_request"),
             (".github/workflows/validate.yml", "push")} <= passed, "Missing release workflows")
    return commit


if __name__ == "__main__":
    sha = verify(os.environ["TAG"], os.environ["BUILD"], os.environ["GITHUB_SHA"])
    print("Verified release", sha)
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print("commit=" + sha, file=output)
