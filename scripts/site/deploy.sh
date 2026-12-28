#!/bin/sh
# Deploys withpompom.com. A deploy naming a folder once published all of site/ and lost the
# page's pictures. An earlier copy left out the friends' link.
#
#   POMPOM_RELEASE_LIVE=1 pnpm site:deploy
#   POMPOM_RELEASE_LIVE=1 pnpm site:deploy --check-only
#
# 1. Copies site/ outside the repository (npx refuses inside it: devEngines), leaving out README.md
#    and the friends' page template, never functions/preview, functions/public or lib/. Builds
#    the picture and logo packs and adds the print files, checking them against mascot-files.json.
# 2. Checks the copy before anything goes up: the page, the friends' link's function and the public
#    channel's second address (functions/public), the signed-file rules both share (lib/), the build
#    folder in wrangler.toml, every file the page refers to, and that the live friends' link
#    already holds the signed files.json its install script needs.
# 3. Deploys with no folder named, so wrangler.toml's pages_build_output_dir is what goes up.
# 4. Checks the new deployment, then withpompom.com itself: the page, every file it refers to, and
#    the friends' link (its page, install script, release file and the package it names), and that
#    /public/ is answered by its function. Also checks the public install addresses, missing
#    addresses, feedback and guide files. With --check-only, checks the live site. Any miss
#    fails loudly, with how to go back to the deployment before.
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
site="$root/site"
friends_code=""
# A diagnostic from a tool or a malformed release file can contain the private code.
public_output() {
  if [ -n "$friends_code" ]; then sed "s/$friends_code/[redacted]/g"; else cat; fi
}
fail() {
  printf 'site:deploy: %s\n' "$*" | public_output >&2
  exit 1
}
out_root="$(cd "$root" && node --import tsx --input-type=module -e 'import { outRoot } from "./scripts/out-dir.ts"; process.stdout.write(outRoot());' 2>/dev/null)" ||
  fail "cannot resolve the output folder (it needs Node and tsx); nothing was deployed"
code_file="$out_root/friends-code"

case "$#:${1:-}" in
  0: | 1:--check-only) ;;
  *) fail "usage: pnpm site:deploy [--check-only]" ;;
esac
check_only="${1:-}"
download="https://github.com/withpompom/pompom/releases/latest/download"

# 1. The copy.
copy="$(mktemp -d)"
trap 'rm -rf "$copy"' EXIT
# Never publish a local preview, including an older version of the kit.
rsync -a --exclude /README.md --exclude /preview --exclude '/public/mascot/*.zip' \
  --exclude '/public/mascot/*.3mf' --exclude '/public/mascot/*.stl' "$site/" "$copy/"
mascot="$(python3 "$root/scripts/site/mascot-packs.py" --site "$copy")" ||
  fail "could not prepare the mascot downloads; nothing was deployed"

# 2. Before deploying.
[ -f "$copy/public/index.html" ] || fail "the copy has no public/index.html; nothing was deployed"
[ -f "$copy/functions/preview/[[path]].js" ] || fail "the copy has no functions/preview: the friends' link would go; nothing was deployed"
[ -f "$copy/functions/public/[[path]].js" ] || fail "the copy has no functions/public: the public channel's second address would go; nothing was deployed"
[ -f "$copy/lib/signed-files.js" ] || fail "the copy has no lib/signed-files.js, which both links' functions need; nothing was deployed"
grep -q '^pages_build_output_dir = "./public"' "$copy/wrangler.toml" || fail "wrangler.toml no longer builds from ./public; nothing was deployed"
# Without a 404.html, Cloudflare Pages answers every unknown address with the home page and 200: an
# install line pointed at a script not there would pipe HTML into sh or iex (5 December 2026).
[ -f "$copy/public/404.html" ] || fail "the copy has no public/404.html, so an unknown address would answer with the home page; nothing was deployed"
# Privacy links to the public repository. Both pages must ship with the public release.
if [ "${POMPOM_RELEASE_LIVE:-}" = 1 ]; then
  grep -Eq '<a([[:space:]][^>]*)?[[:space:]]href="/install"' "$copy/public/index.html" ||
    fail "the homepage does not link to /install; nothing was deployed"
elif [ -z "$check_only" ]; then
  fail "the privacy page must wait for the public release (POMPOM_RELEASE_LIVE=1); nothing was deployed"
fi
[ -f "$copy/public/privacy/index.html" ] || fail "the copy has no public/privacy/index.html; nothing was deployed"
# The install scripts are redirects, checked on their own after deploying (check_install).
refs="$(grep -hoE '((src|href|poster)="/|url\(/)[^"#?)]*' "$copy/public/index.html" "$copy/public/404.html" "$copy/public/privacy/index.html" "$copy/public/install.html" | sed 's@^[^/]*/@@' | grep -vE '^$|^install\.(sh|ps1)$' | sort -u)"
for r in $refs; do
  # The friends' link is served by its function and checked after deploying.
  case "$r" in
    preview | preview/*) continue ;;
    install) r=install.html ;;
  esac
  [ -e "$copy/public/$r" ] || fail "a page refers to /$r, which is not in public/; nothing was deployed"
done

# The friends' link serves install.sh and its sums only as a signed files.json names them: with the
# live link not yet holding one, this deploy would answer 404 for the install line (26 October 2026,
# when a deploy found that out only afterwards). Checked here, before anything goes up.
# Without the code, the link cannot be checked before or after: refused rather than deployed blind.
[ -f "$code_file" ] || fail "the friends' code is missing; set POMPOM_RUNS to its root folder; the friends' link cannot be checked; nothing was deployed"
if [ -f "$code_file" ]; then
  code_from_file="$(tr -d '[:space:]' <"$code_file")"
  printf '%s\n' "$code_from_file" | grep -Eq '^[0-9a-f]{32}$' || fail "invalid friends' code; nothing was deployed"
  friends_code="$code_from_file"
  live="https://withpompom.com/preview/$friends_code"
  for f in files.json files.json.sig; do
    s="$(curl -sL -o /dev/null -r 0-0 -w '%{http_code}' "$live/$f")"
    case "$s" in 200 | 206) ;; *) fail "the friends' link has no $f yet (it answered $s), so install.sh would answer 404 after this deploy. Sign and upload files.json and files.json.sig first (docs/site-notes.md); nothing was deployed" ;; esac
  done
  # Since card S6 (27 November 2026) the link serves nothing but the update files without a signed
  # files.json in force that names the page: one signed before that would leave the friends with a 404.
  list="$(curl -s "$live/files.json")"
  # Its expiry as sign.ts writes it (toISOString), which orders as text: one gone by is refused too.
  ends="$(printf '%s' "$list" | grep -oE '"expires": *"[0-9T:.Z-]+"' | grep -oE '[0-9]{4}-[0-9T:.Z-]+' | head -1)"
  [ -n "$ends" ] && expr "$ends" \> "$(date -u +%Y-%m-%dT%H:%M:%S)" >/dev/null && printf '%s' "$list" | grep -q '"index.html"' ||
    fail "the friends' link's files.json has no expiry, has run out (${ends:-none}) or does not name the page, so the link would answer 404 after this deploy. Sign again with pnpm release:sign and upload files.json, its .sig and index.html first (docs/site-notes.md); nothing was deployed"
  # Close to running out: said, not refused (the link 404s from then until signed again).
  expr "$ends" \> "$(date -u -v+7d +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -u -d '+7 days' +%Y-%m-%dT%H:%M:%S)" >/dev/null ||
    echo "Note: the friends' link's files.json runs out at $ends, within 7 days; sign again soon." | public_output >&2
  # An archive is served only with release.json in force and of files.json's version (S6): one
  # left over from before would answer 404 for every package.
  rel="$(curl -s "$live/release.json")"
  version_of() { printf '%s' "$1" | grep -oE '"version": *"[^"]+"' | head -1 | sed 's/.*"\([^"]*\)"$/\1/'; }
  rel_ends="$(printf '%s' "$rel" | grep -oE '"expires": *"[0-9T:.Z-]+"' | grep -oE '[0-9]{4}-[0-9T:.Z-]+' | head -1)"
  [ -n "$(version_of "$rel")" ] && [ "$(version_of "$rel")" = "$(version_of "$list")" ] &&
    [ -n "$rel_ends" ] && expr "$rel_ends" \> "$(date -u +%Y-%m-%dT%H:%M:%S)" >/dev/null ||
    fail "the friends' link's release.json (version $(version_of "$rel"), expires ${rel_ends:-none}) is not in force or not of files.json's version ($(version_of "$list")), so every package would answer 404 after this deploy. Upload the release.json and .sig release:sign wrote with this files.json (docs/site-notes.md); nothing was deployed"
  # And the page there is the one it names: an old page left in place would be a 404 (Codex, r2).
  want="$(printf '%s' "$list" | tr -d ' \n' | grep -oE '"index.html":\{"size":[0-9]+,"sha256":"[0-9a-f]{64}"' | grep -oE '[0-9a-f]{64}')"
  got="$(curl -sf "$live/" | shasum -a 256 | cut -d' ' -f1)"
  [ -n "$want" ] && [ "$got" = "$want" ] ||
    fail "the friends' page on the link is not the one its files.json names (sha256 $got), so it would answer 404 after this deploy. Upload the index.html release:sign wrote first (docs/site-notes.md); nothing was deployed"
fi

# The agent guide's web files (docs/agent-guide-plan.md, 3.5): when in the site, exactly what the
# generator makes from the registry with the release's default switches; a stale copy is refused.
(cd "$root" && pnpm -s exec tsx --conditions=source scripts/site/llms.ts --check "$copy/public") ||
  fail "llms.txt or llms-full.txt is not what the generator makes; nothing was deployed"

# 3. Deploy: no folder named, ever.
deployment=""
if [ -z "$check_only" ]; then
  # The account is named in the environment or in a file of this Mac's own, never here: this file
  # is public. With neither, wrangler takes the signed-in account.
  account=${CLOUDFLARE_ACCOUNT_ID:-}
  if [ -z "$account" ] && [ -n "${HOME:-}" ] && [ -r "$HOME/.config/pompom/cloudflare-account-id" ]; then
    account=$(cat "$HOME/.config/pompom/cloudflare-account-id")
  fi
  out="$(cd "$copy" && env -u CLOUDFLARE_API_TOKEN WRANGLER_SEND_METRICS=false \
    ${account:+"CLOUDFLARE_ACCOUNT_ID=$account"} \
    npx --yes wrangler@4.147.0 pages deploy --branch main --commit-dirty=true 2>&1)" ||
    fail "wrangler failed: $(printf '%s' "$out" | tail -5)"
  deployment="$(printf '%s' "$out" | grep -oE 'https://[0-9a-f]+\.withpompom\.pages\.dev' | tail -1)"
  [ -n "$deployment" ] || fail "no deployment address in wrangler's answer: $(printf '%s' "$out" | tail -3)"
  echo "Deployed: $deployment"
  sleep 10
fi

# 4. After deploying: the deployment, then the live site.
answers() { curl -sL -o /dev/null -r 0-0 -w '%{http_code}' "$1"; }
bad=""
problem() { bad="$bad
  $*"; }

# Inspect the site's own answer before following it. Before the first release a local 404
# would otherwise look just like GitHub's 404 for a correctly redirected install address.
redirect() { curl --proto '=https' -s -o /dev/null -w '%{http_code} %{redirect_url}' "$1"; }

check_install() {
  install_url="$1/$2"
  if [ "$(redirect "$install_url")" != "302 $download/$2" ]; then
    problem "$install_url did not redirect to its release file with a 302"
    return
  fi
  body="$copy/install-check"
  if ! result="$(curl --proto '=https' --proto-redir '=https' -sL -o "$body" -w '%{http_code} %{content_type}' "$install_url")"; then
    problem "$install_url could not be fetched"
    return
  fi
  status="${result%% *}"
  case "$status" in
    200) ;;
    404)
      [ "${POMPOM_RELEASE_LIVE:-}" != 1 ] || problem "$install_url answered 404 after release"
      return
      ;;
    *) problem "$install_url answered $status"; return ;;
  esac
  if printf '%s\n' "${result#* }" | grep -qiE '^(text/html|application/xhtml\+xml)(;|$)' ||
    LC_ALL=C grep -qiE '^[[:space:]]*<[[:alpha:]!?]|<(!doctype[[:space:]]+html|html|head|body)([[:space:]>]|$)' "$body"; then
    problem "$install_url answered with a web page"
  elif [ "$2" = install.sh ] && [ "$(head -c 2 "$body")" != '#!' ]; then
    problem "$install_url does not start with #!"
  elif ! grep -Fq "Pompom's install script" "$body"; then
    problem "$install_url has no Pompom install marker"
  elif [ -f "$copy/SHA256SUMS" ]; then
    want="$(awk -v file="$2" 'NF == 2 && $2 == file { print $1 }' "$copy/SHA256SUMS")"
    got="$(shasum -a 256 "$body" | cut -d' ' -f1)"
    [ -n "$got" ] && [ "$want" = "$got" ] || problem "$install_url does not match SHA256SUMS"
  fi
}

check() {
  for f in "" $refs; do
    s="$(answers "$1/$f")"
    case "$s" in 200 | 206) ;; *) bad="$bad
  $1/$f answered $s" ;; esac
  done
  # A range request alone would miss a truncated download. Count the bytes served.
  while read -r name size; do
    url="$1/mascot/$name"
    if ! result="$(curl -sL -o /dev/null -w '%{http_code} %{size_download}' "$url")"; then
      problem "$url could not be fetched"
    elif [ "$result" != "200 $size" ]; then
      problem "$url answered ${result%% *} with ${result#* } bytes, expected 200 with $size bytes"
    fi
  done <<EOF
$mascot
EOF
  for ext in sh ps1; do
    missing="$1/pompom-site-check-missing.$ext"
    s="$(curl -s -o /dev/null -w '%{http_code}' "$missing")"
    [ "$s" = 404 ] || problem "$missing answered $s, expected 404"
    check_install "$1" "install.$ext"
  done
  for f in feedback feedback/; do
    target="$(awk -v path="/$f" '$1 == path && $3 == 302 { print $2 }' "$copy/public/_redirects")"
    [ -n "$target" ] && [ "$(redirect "$1/$f")" = "302 $target" ] ||
      problem "$1/$f did not redirect to the feedback form"
  done
  # The guide goes up only when its two generated files are included in the site.
  for f in llms.txt llms-full.txt; do
    s="$(curl -s -o "$copy/guide-check" -w '%{http_code}' "$1/$f")"
    if [ -f "$copy/public/$f" ]; then
      [ "$s" = 200 ] && cmp -s "$copy/public/$f" "$copy/guide-check" ||
        problem "$1/$f did not answer with the published guide"
    else
      [ "$s" = 404 ] || problem "$1/$f answered $s, expected 404"
    fi
  done
  # The public channel's second address: holds files only once `pnpm release:mirror --upload` has
  # run, so its function is checked by a name it never serves, which only it answers with a 404.
  # Its 404 is "Not found." with no-store: the site's static 404.html is neither.
  s="$(curl -s -D - -o "$copy/public-check" "$1/public/pompom-site-check.txt" | tr -d '\r')"
  printf '%s\n' "$s" | head -1 | grep -q ' 404' &&
    printf '%s\n' "$s" | grep -qi '^cache-control: no-store' &&
    [ "$(cat "$copy/public-check")" = "Not found." ] || bad="$bad
  $1/public/ did not answer with its function's 404"
  # Once a release has been mirrored there (pnpm release:mirror --upload), it must answer.
  if [ -n "${POMPOM_PUBLIC_MIRRORED:-}" ]; then
    # No redirect followed: Pompom refuses one from this address.
    s="$(curl -s -o /dev/null -r 0-0 -w '%{http_code}' "$1/public/release.json")"
    case "$s" in 200 | 206) ;; *) bad="$bad
  $1/public/release.json answered $s" ;; esac
  fi
  if [ -f "$code_file" ]; then
    link="$1/preview/$friends_code"
    for f in "" index.html install.sh install.ps1 release.json release.json.sig files.json files.json.sig; do
      s="$(answers "$link/$f")"
      case "$s" in 200 | 206) ;; *) bad="$bad
  the friends' link's /$f answered $s" ;; esac
    done
    # Every sum file the signed list names must be there too (each one is uploaded by hand).
    sums="$(curl -sf "$link/files.json" | grep -oE '"pompom-[0-9a-z.-]+\.(tar\.gz|zip)\.sha256"' | tr -d '"' | sort -u)"
    [ -n "$sums" ] || bad="$bad
  the friends' file list names no sum file (or could not be fetched)"
    for f in $sums; do
      s="$(answers "$link/$f")"
      case "$s" in 200 | 206) ;; *) bad="$bad
  the friends' link's /$f answered $s" ;; esac
    done
    pkg="$(curl -s "$link/release.json" | grep -oE 'pompom-[0-9a-z.-]+-darwin-arm64\.tar\.gz' | head -1)"
    if [ -z "$pkg" ]; then
      bad="$bad
  the friends' release file names no package"
    else
      s="$(answers "$link/$pkg")"
      case "$s" in 200 | 206) ;; *) bad="$bad
  the friends' package $pkg answered $s" ;; esac
      # The function checks a package's name and size, not its bytes (a 45 MB hash per download
      # risks the CPU limit): fetched whole here, it must have the SHA-256 the release names.
      want="$(curl -s "$link/release.json" | tr -d ' \n' | grep -oE "\"name\":\"$pkg\",\"size\":[0-9]+,\"sha256\":\"[0-9a-f]{64}\"" | grep -oE '[0-9a-f]{64}')"
      got="$(curl -sf "$link/$pkg" | shasum -a 256 | cut -d' ' -f1)"
      [ -n "$want" ] && [ "$got" = "$want" ] || bad="$bad
  the friends' package $pkg is not the bytes its release names (sha256 $got)"
    fi
  else
    echo "No $code_file: the friends' link was not checked."
  fi
}
if [ "${POMPOM_RELEASE_LIVE:-}" = 1 ]; then
  if ! s="$(curl --proto '=https' --proto-redir '=https' -sL -o "$copy/SHA256SUMS" -w '%{http_code}' "$download/SHA256SUMS")" || [ "$s" != 200 ]; then
    rm -f "$copy/SHA256SUMS"
    problem "could not fetch SHA256SUMS from the latest GitHub release"
  fi
fi
[ -z "$deployment" ] || check "$deployment"
check "https://withpompom.com"
if [ -n "$bad" ]; then
  printf 'site:deploy: the site is live but not whole:%s\n' "$bad" | public_output >&2
  if [ -n "$deployment" ]; then
    printf 'Go back now: Cloudflare dashboard, Workers & Pages, withpompom, Deployments, the one before %s, "Rollback to this deployment".\n' "$deployment" >&2
  fi
  exit 1
fi
echo "Checked: the pages and their files, install addresses, missing addresses, guide, feedback, friends' link and /public/."
