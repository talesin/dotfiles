#!/usr/bin/env bash
# Status line for Claude Code, shared by the primary (~/.claude) and secondary
# (~/.claude-secondary) profiles. The profile label is passed as $1 rather than
# sniffed from the environment, since the primary profile deliberately leaves
# CLAUDE_CONFIG_DIR unset.
#
# Two lines when they fit:
#   <badge>  <dir> [wt:<name>]  (<branch> +S ~M)  <model>
#   <bar> <pct>% | $<cost> | <m>m<s>s | 5h:<n>%
# Three when the first is too wide:
#   <badge>  <dir>
#   [wt:<name>]  (<branch> +S ~M)  <model>
#   <bar> ...
# and when <badge>  <dir> is itself too wide, the directory is its folder name:
#   <badge>  <folder>
#   [wt:<name>]  (<branch> +S ~M)  <model>
#   <bar> ...
# The width comes from COLUMNS, which Claude Code sets on each run; there is no
# tty to ask. A line may take COLUMNS - 4 columns, and the line with the model
# leaves room for the route the model-router mod appends to it. When COLUMNS is
# unset, not a number or zero, the two-line layout is printed.
#
# The line with the path shows the working directory with $HOME as ~. The
# worktree name appears when the session runs in one, followed by the git branch
# with the counts of staged (+S) and unstaged (~M) changed files, and the model.
# The last line shows a 10-cell context window bar (green below 70%, yellow to
# 89%, red from 90%), the session cost and duration, and the five-hour rate
# limit when the payload carries it.
# Every git call passes --no-optional-locks so the status line never holds the
# index lock against the user's own git commands.
#
# Without jq, or when the payload is not JSON, only the badge is printed.
#
# Wired in via settings.json "statusLine": { "type": "command", "command": ... }.
# The primary profile's entry is written by install-claude-settings
# (setup-common.sh); the secondary profile's is seeded by functions/claude and
# kept current by install-claude-settings.
#
# Must always exit 0: Claude Code discards the status line output on a
# non-zero exit and leaves the previous line on screen.

profile="${1:-primary}"
payload="$(cat)"

case "$profile" in
  secondary)
    label=" SECONDARY "
    # reverse video + magenta background, bold
    badge_style=$'\033[7;35;1m'
    ;;
  *)
    label=" PRIMARY "
    # reverse video + cyan background, bold
    badge_style=$'\033[7;36;1m'
    ;;
esac
reset=$'\033[0m'
dim=$'\033[2m'
green=$'\033[32m'
yellow=$'\033[33m'
red=$'\033[31m'

badge="${badge_style}${label}${reset}"

fields=""
if command -v jq >/dev/null 2>&1; then
  # One jq call, fields joined by the unit separator. A non-whitespace IFS in
  # read keeps empty fields in place. Numbers are floored here, except the cost.
  fields="$(printf '%s' "$payload" | jq -r '
    [ (.workspace.current_dir // .cwd // ""),
      (.model.display_name // ""),
      (.worktree.name // .workspace.git_worktree // ""),
      ((.context_window.used_percentage // 0) | floor),
      (.cost.total_cost_usd // 0),
      ((.cost.total_duration_ms // 0) | floor),
      (if .rate_limits.five_hour.used_percentage == null then ""
       else (.rate_limits.five_hour.used_percentage | floor) end)
    ] | map(tostring) | join("\u001f")' 2>/dev/null)" || fields=""
fi

if [ -z "$fields" ]; then
  printf '%s\n' "$badge"
  exit 0
fi

IFS=$'\037' read -r dir model wt pct cost dur_ms five <<<"$fields"

# Collapse $HOME to ~ for display.
git_dir="$dir"
if [ -n "$dir" ]; then
  case "$dir" in
    "$HOME") dir="~" ;;
    "$HOME"/*) dir="~${dir#"$HOME"}" ;;
  esac
fi

branch=""
staged=0
modified=0
if [ -n "$git_dir" ] && command -v git >/dev/null 2>&1; then
  branch="$(git --no-optional-locks -C "$git_dir" branch --show-current 2>/dev/null)"
  if [ -n "$branch" ]; then
    staged="$(git --no-optional-locks -C "$git_dir" diff --cached --numstat 2>/dev/null | wc -l | tr -d ' ')"
    modified="$(git --no-optional-locks -C "$git_dir" diff --numstat 2>/dev/null | wc -l | tr -d ' ')"
  fi
fi

# head is the badge and directory, tail is everything after them. Each has a
# twin without color codes, whose length is its width on screen.
head="$badge"
head_plain="$label"
if [ -n "$dir" ]; then
  head="${head}  ${dir}"
  head_plain="${head_plain}  ${dir}"
fi

tail=""
tail_plain=""
if [ -n "$wt" ]; then
  tail="${dim}[wt:${wt}]${reset}"
  tail_plain="[wt:${wt}]"
fi
if [ -n "$branch" ]; then
  git_info="$branch"
  git_plain="$branch"
  if [ "${staged:-0}" -gt 0 ]; then
    git_info="${git_info} ${green}+${staged}${reset}"
    git_plain="${git_plain} +${staged}"
  fi
  if [ "${modified:-0}" -gt 0 ]; then
    git_info="${git_info} ${yellow}~${modified}${reset}"
    git_plain="${git_plain} ~${modified}"
  fi
  tail="${tail:+${tail}  }(${git_info})"
  tail_plain="${tail_plain:+${tail_plain}  }(${git_plain})"
fi
if [ -n "$model" ]; then
  tail="${tail:+${tail}  }${model}"
  tail_plain="${tail_plain:+${tail_plain}  }${model}"
fi

# On one line the worktree name sits one space after the directory.
gap="  "
[ -n "$wt" ] && gap=" "
line1="${head}${tail:+${gap}${tail}}"
line1_plain="${head_plain}${tail_plain:+${gap}${tail_plain}}"

width="${COLUMNS:-0}"
case "$width" in ''|*[!0-9]*) width=0 ;; esac
max=$((width - 4))
# the width of " → sonnet medium · exec"
route_reserve=23

tail_line=""
if [ "$width" -gt 0 ] && [ -n "$dir" ] && [ -n "$tail" ] &&
  [ $((${#line1_plain} + route_reserve)) -gt "$max" ]; then
  # ~ and / have no shorter form
  if [ "${#head_plain}" -gt "$max" ] && [ -n "${dir##*/}" ]; then
    head="${badge}  ${dir##*/}"
  fi
  line1="$head"
  tail_line="$tail"
fi

case "$pct" in ''|*[!0-9]*) pct=0 ;; esac
case "$dur_ms" in ''|*[!0-9]*) dur_ms=0 ;; esac

if [ "$pct" -ge 90 ]; then
  bar_color="$red"
elif [ "$pct" -ge 70 ]; then
  bar_color="$yellow"
else
  bar_color="$green"
fi
filled=$((pct / 10))
[ "$filled" -gt 10 ] && filled=10
bar=""
i=0
while [ "$i" -lt 10 ]; do
  if [ "$i" -lt "$filled" ]; then bar="${bar}▓"; else bar="${bar}░"; fi
  i=$((i + 1))
done

cost_fmt="$(LC_ALL=C printf '%.2f' "$cost" 2>/dev/null)" || cost_fmt="0.00"
secs=$((dur_ms / 1000))
sep=" ${dim}|${reset} "

bar_line="${bar_color}${bar}${reset} ${pct}%${sep}${yellow}\$${cost_fmt}${reset}${sep}$((secs / 60))m$((secs % 60))s"
[ -n "$five" ] && bar_line="${bar_line}${sep}${dim}5h:${five}%${reset}"

printf '%s\n' "$line1"
[ -n "$tail_line" ] && printf '%s\n' "$tail_line"
printf '%s\n' "$bar_line"
exit 0
