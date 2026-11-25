#!/usr/bin/env python3
"""Run SQL against the TradingView Supabase project via the Management API.

Uses the stored custom.supabase PAT via the dynamic-credential surrogate,
so no token is read from the environment, printed, or stored in a file.
The credential is swapped in only on the approved request to
api.supabase.com, the host registered for custom.supabase.

Project: TradingView, ref sgnnvnvejarygpzydaqk, region ap-northeast-1.

Usage:
  python3 scripts/supabase-query.py --query "select count(*) from public.drawings"
  python3 scripts/supabase-query.py supabase/migrations/20261125_drawings_preferences.sql
"""
import json
import sys
import urllib.request
import urllib.error

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request

REF = "sgnnvnvejarygpzydaqk"
URL = f"https://api.supabase.com/v1/projects/{REF}/database/query"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def run_query(sql):
    data = json.dumps({"query": sql}).encode("utf-8")
    request = urllib.request.Request(URL, data=data, method="POST")
    request.add_header("Content-Type", "application/json")
    add_surrogate_to_request(request, "custom.supabase", allowed_hosts=["api.supabase.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=60) as response:
            body = response.read().decode("utf-8", errors="replace")
            print(f"HTTP {response.status}")
            print(body[:8000])
            return 0
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        print(f"FAILED HTTP {e.code}\n{body[:8000]}", file=sys.stderr)
        return 1
    except Exception as e:
        print(f"FAILED {e}", file=sys.stderr)
        return 1


def main():
    args = sys.argv[1:]
    if len(args) == 2 and args[0] == "--query":
        return run_query(args[1])
    if len(args) != 1:
        print("Usage: supabase-query.py <migration-file> | --query <sql>", file=sys.stderr)
        return 2
    with open(args[0], "r", encoding="utf-8") as f:
        sql = f.read()
    print(f"Applying {args[0]} ({len(sql)} bytes)")
    return run_query(sql)


if __name__ == "__main__":
    raise SystemExit(main())
